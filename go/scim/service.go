package scim

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

// Schema URNs of the protocol messages and discovery documents.
const (
	ListResponseSchema = "urn:ietf:params:scim:api:messages:2.0:ListResponse"
	ContentType        = "application/scim+json"
	MaxResults         = 1000
)

// Reference points at another resource: a group's member, a user's group.
type Reference struct {
	Value   string `json:"value"`
	Display string `json:"display,omitempty"`
}

// Email is one of a user's e-mail addresses.
type Email struct {
	Value   string
	Type    string
	Primary bool
}

// Name is a user's name.
type Name struct{ GivenName, FamilyName, Formatted string }

// Enterprise is the enterprise extension of a user.
type Enterprise struct{ EmployeeNumber, Department, ManagerID string }

// UserResource is a user a directory provisions.
type UserResource struct {
	ID, ExternalID, UserName, DisplayName string
	Name                                  *Name
	Emails                                []Email
	Active                                bool
	Enterprise                            *Enterprise
	Created, LastModified                 time.Time
}

// GroupResource is a group a directory provisions.
type GroupResource struct {
	ID, ExternalID, DisplayName string
	Members                     []Reference
	Created, LastModified       time.Time
}

// Page is a page of a list.
type Page[T any] struct {
	TotalResults int
	Resources    []T
}

// Store is where the application keeps what a directory provisions. List answers a filter already parsed and
// checked: Matches evaluates one in memory, and a database store translates at least what directories send
// (userName eq, externalId eq, members[value eq]). Create and Replace keep userName (users) and displayName (groups)
// unique case-insensitively with a unique index, failing with a 409 uniqueness *Error; the service checks first only
// for a clear error. Delete may only deactivate a user: the application decides. When a user's active turns false, the
// application ends their sessions and refresh tokens.
type Store[T any] interface {
	Find(ctx context.Context, id string) (T, bool, error)
	// List: the resources matching filter (nil: all), count of them from the 1-based startIndex.
	List(ctx context.Context, filter *Filter, startIndex, count int) (Page[T], error)
	Create(ctx context.Context, resource T) error
	Replace(ctx context.Context, resource T) error
	Delete(ctx context.Context, id string) error
}

type object = map[string]any

func invalidValue(detail string) *Error { return &Error{400, "invalidValue", detail} }

func meta(resourceType string, created, lastModified time.Time, location string) object {
	m := object{"resourceType": resourceType, "created": created.UTC().Format(time.RFC3339Nano), "lastModified": lastModified.UTC().Format(time.RFC3339Nano)}
	if location != "" {
		m["location"] = location
	}
	return m
}

func setText(m object, key, value string) {
	if value != "" {
		m[key] = value
	}
}

// UserJSON is the user's SCIM JSON; groups are the groups it is a member of.
func UserJSON(u *UserResource, baseURL string, groups []Reference) object {
	m := object{"schemas": []any{UserSchema}, "id": u.ID, "userName": u.UserName, "active": u.Active}
	setText(m, "externalId", u.ExternalID)
	setText(m, "displayName", u.DisplayName)
	if u.Name != nil {
		n := object{}
		setText(n, "givenName", u.Name.GivenName)
		setText(n, "familyName", u.Name.FamilyName)
		setText(n, "formatted", u.Name.Formatted)
		if len(n) > 0 {
			m["name"] = n
		}
	}
	if len(u.Emails) > 0 {
		emails := []any{}
		for _, e := range u.Emails {
			o := object{"value": e.Value}
			setText(o, "type", e.Type)
			if e.Primary {
				o["primary"] = true
			}
			emails = append(emails, o)
		}
		m["emails"] = emails
	}
	if len(groups) > 0 {
		gs := []any{}
		for _, g := range groups {
			o := object{"value": g.Value}
			setText(o, "display", g.Display)
			gs = append(gs, o)
		}
		m["groups"] = gs
	}
	if e := u.Enterprise; e != nil {
		m["schemas"] = []any{UserSchema, EnterpriseUserSchema}
		x := object{}
		setText(x, "employeeNumber", e.EmployeeNumber)
		setText(x, "department", e.Department)
		if e.ManagerID != "" {
			x["manager"] = object{"value": e.ManagerID}
		}
		m[EnterpriseUserSchema] = x
	}
	location := ""
	if baseURL != "" {
		location = baseURL + "/Users/" + u.ID
	}
	m["meta"] = meta("User", u.Created, u.LastModified, location)
	return m
}

// GroupJSON is the group's SCIM JSON.
func GroupJSON(g *GroupResource, baseURL string) object {
	m := object{"schemas": []any{GroupSchema}, "id": g.ID, "displayName": g.DisplayName}
	setText(m, "externalId", g.ExternalID)
	if len(g.Members) > 0 {
		ms := []any{}
		for _, r := range g.Members {
			o := object{"value": r.Value}
			setText(o, "display", r.Display)
			ms = append(ms, o)
		}
		m["members"] = ms
	}
	location := ""
	if baseURL != "" {
		location = baseURL + "/Groups/" + g.ID
	}
	m["meta"] = meta("Group", g.Created, g.LastModified, location)
	return m
}

func text(node any, name string) (string, error) {
	v, _ := get(node, name)
	if v == nil {
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		return "", invalidValue(name + " is a string.")
	}
	return s, nil
}

func flag(node any, name string) (*bool, error) {
	v, _ := get(node, name)
	switch v := v.(type) {
	case nil:
		return nil, nil
	case bool:
		return &v, nil
	case string: // Entra sends "True" and "False" as strings for active.
		if b, err := strconv.ParseBool(v); err == nil && (strings.EqualFold(v, "true") || strings.EqualFold(v, "false")) {
			return &b, nil
		}
	}
	return nil, invalidValue(name + " is a boolean.")
}

func items(node any, name string) ([]object, error) {
	v, _ := get(node, name)
	if v == nil {
		return nil, nil
	}
	list, ok := v.([]any)
	if !ok {
		return nil, invalidValue(name + " is a list.")
	}
	out := []object{}
	for _, i := range list {
		o, ok := i.(object)
		if !ok {
			return nil, invalidValue("Every " + name + " value is an object.")
		}
		out = append(out, o)
	}
	return out, nil
}

// texts reads several string attributes, stopping at the first error.
func texts(node any, names ...string) ([]string, error) {
	out := make([]string, len(names))
	for i, n := range names {
		s, err := text(node, n)
		if err != nil {
			return nil, err
		}
		out[i] = s
	}
	return out, nil
}

// ToUser reads a user from a request's JSON. Only the attributes spec/scim.md lists are kept; names are
// case-insensitive.
func ToUser(json object, id string, created, lastModified time.Time) (*UserResource, error) {
	t, err := texts(json, "externalId", "userName", "displayName")
	if err != nil {
		return nil, err
	}
	if t[1] == "" {
		return nil, invalidValue("userName is required.")
	}
	u := &UserResource{ID: id, ExternalID: t[0], UserName: t[1], DisplayName: t[2], Active: true, Created: created, LastModified: lastModified}
	if n, _ := get(json, "name"); n != nil {
		if _, ok := n.(object); ok {
			nt, err := texts(n, "givenName", "familyName", "formatted")
			if err != nil {
				return nil, err
			}
			u.Name = &Name{nt[0], nt[1], nt[2]}
		}
	}
	emails, err := items(json, "emails")
	if err != nil {
		return nil, err
	}
	primaries := 0
	for _, e := range emails {
		et, err := texts(e, "value", "type")
		if err != nil {
			return nil, err
		}
		if et[0] == "" {
			return nil, invalidValue("Every e-mail needs a value.")
		}
		p, err := flag(e, "primary")
		if err != nil {
			return nil, err
		}
		primary := p != nil && *p
		if primary {
			primaries++
		}
		u.Emails = append(u.Emails, Email{et[0], et[1], primary})
	}
	if primaries > 1 {
		return nil, invalidValue("At most one e-mail is primary.")
	}
	active, err := flag(json, "active")
	if err != nil {
		return nil, err
	}
	if active != nil {
		u.Active = *active
	}
	if x, _ := get(json, EnterpriseUserSchema); x != nil {
		if _, ok := x.(object); ok {
			xt, err := texts(x, "employeeNumber", "department")
			if err != nil {
				return nil, err
			}
			manager, _ := get(x, "manager")
			mid, err := text(manager, "value")
			if err != nil {
				return nil, err
			}
			u.Enterprise = &Enterprise{xt[0], xt[1], mid}
		}
	}
	return u, nil
}

// ToGroup reads a group from a request's JSON.
func ToGroup(json object, id string, created, lastModified time.Time) (*GroupResource, error) {
	t, err := texts(json, "externalId", "displayName")
	if err != nil {
		return nil, err
	}
	if t[1] == "" {
		return nil, invalidValue("displayName is required.")
	}
	g := &GroupResource{ID: id, ExternalID: t[0], DisplayName: t[1], Created: created, LastModified: lastModified}
	members, err := items(json, "members")
	if err != nil {
		return nil, err
	}
	for _, m := range members {
		mt, err := texts(m, "value", "display")
		if err != nil {
			return nil, err
		}
		if mt[0] == "" {
			return nil, invalidValue("Every member needs a value.")
		}
		g.Members = append(g.Members, Reference{mt[0], mt[1]})
	}
	return g, nil
}

// memoryStore keeps resources in memory, for one process, tests and development.
type memoryStore[T any] struct {
	mu     sync.Mutex
	all    map[string]T
	order  []string
	kind   Kind
	id     func(T) string
	unique string
	json   func(T) object
}

// NewMemoryUsers is a Store of users in memory; filters evaluated with Matches.
func NewMemoryUsers() Store[*UserResource] {
	return &memoryStore[*UserResource]{all: map[string]*UserResource{}, kind: User, unique: "userName",
		id: func(u *UserResource) string { return u.ID }, json: func(u *UserResource) object { return UserJSON(u, "", nil) }}
}

// NewMemoryGroups is a Store of groups in memory; filters evaluated with Matches.
func NewMemoryGroups() Store[*GroupResource] {
	return &memoryStore[*GroupResource]{all: map[string]*GroupResource{}, kind: Group, unique: "displayName",
		id: func(g *GroupResource) string { return g.ID }, json: func(g *GroupResource) object { return GroupJSON(g, "") }}
}

func (s *memoryStore[T]) Find(_ context.Context, id string) (T, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.all[id]
	return r, ok, nil
}

func (s *memoryStore[T]) List(_ context.Context, f *Filter, startIndex, count int) (Page[T], error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	hits := []T{}
	for _, id := range s.order {
		if r := s.all[id]; f == nil || Matches(f, s.json(r), s.kind, nil) {
			hits = append(hits, r)
		}
	}
	from := min(startIndex-1, len(hits))
	return Page[T]{len(hits), hits[from:min(from+count, len(hits))]}, nil
}

func (s *memoryStore[T]) save(r T) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, _ := get(s.json(r), s.unique)
	for id, o := range s.all {
		if id != s.id(r) && Matches(&Filter{Op: "eq", Path: s.unique, Value: value}, s.json(o), s.kind, nil) {
			return &Error{409, "uniqueness", s.unique + " is already taken."}
		}
	}
	if _, ok := s.all[s.id(r)]; !ok {
		s.order = append(s.order, s.id(r))
	}
	s.all[s.id(r)] = r
	return nil
}

func (s *memoryStore[T]) Create(_ context.Context, r T) error  { return s.save(r) }
func (s *memoryStore[T]) Replace(_ context.Context, r T) error { return s.save(r) }
func (s *memoryStore[T]) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.all, id)
	s.order = slices.DeleteFunc(s.order, func(o string) bool { return o == id })
	return nil
}

// Service is the SCIM service provider of spec/scim.md over the application's stores: JSON in, JSON out, errors as
// *Error.
type Service struct {
	Users  Store[*UserResource]
	Groups Store[*GroupResource]
	Now    func() time.Time // default time.Now
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func notFound(what, id string) *Error {
	return &Error{404, "", fmt.Sprintf("%s %s not found.", what, id)}
}

func (s *Service) findUser(ctx context.Context, id string) (*UserResource, error) {
	u, ok, err := s.Users.Find(ctx, id)
	if err == nil && !ok {
		err = notFound("User", id)
	}
	return u, err
}

func (s *Service) findGroup(ctx context.Context, id string) (*GroupResource, error) {
	g, ok, err := s.Groups.Find(ctx, id)
	if err == nil && !ok {
		err = notFound("Group", id)
	}
	return g, err
}

// userOut adds groups, which is read-only on a user: it comes from the groups' members.
func (s *Service) userOut(ctx context.Context, u *UserResource, baseURL string) (object, error) {
	page, err := s.Groups.List(ctx, &Filter{Op: "valuePath", Path: "members", Inner: &Filter{Op: "eq", Path: "value", Value: u.ID}}, 1, MaxResults)
	if err != nil {
		return nil, err
	}
	refs := []Reference{}
	for _, g := range page.Resources {
		refs = append(refs, Reference{g.ID, g.DisplayName})
	}
	return UserJSON(u, baseURL, refs), nil
}

// unique gives a clear error for the common case. Two racing writes both pass it; the store's unique index refuses
// the second.
func unique[T any](ctx context.Context, store Store[T], idOf func(T) string, path, value, id string) error {
	same, err := store.List(ctx, &Filter{Op: "eq", Path: path, Value: value}, 1, 2)
	if err != nil {
		return err
	}
	for _, r := range same.Resources {
		if idOf(r) != id {
			return &Error{409, "uniqueness", path + " is already taken."}
		}
	}
	return nil
}

func userID(u *UserResource) string   { return u.ID }
func groupID(g *GroupResource) string { return g.ID }

// Query is a list request: the filter (empty: none), startIndex and count (0: the default).
type Query struct {
	Filter            string
	StartIndex, Count int
	HasCount          bool
}

func (q Query) parse(kind Kind) (*Filter, int, int, error) {
	var f *Filter
	if q.Filter != "" {
		var err error
		if f, err = ParseFilter(q.Filter); err != nil {
			return nil, 0, 0, err
		}
		if err := CheckFilter(f, kind, nil); err != nil {
			return nil, 0, 0, err
		}
	}
	count := 100
	if q.HasCount {
		count = min(max(q.Count, 0), MaxResults)
	}
	return f, max(q.StartIndex, 1), count, nil
}

func listResponse(total, start int, resources []any) object {
	return object{"schemas": []any{ListResponseSchema}, "totalResults": total, "startIndex": start, "itemsPerPage": len(resources), "Resources": resources}
}

func asObject(body any) (object, error) {
	if o, ok := body.(object); ok {
		return o, nil
	}
	return nil, &Error{400, "invalidSyntax", "The body is a JSON object."}
}

func (s *Service) GetUser(ctx context.Context, id, baseURL string) (object, error) {
	u, err := s.findUser(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.userOut(ctx, u, baseURL)
}

func (s *Service) ListUsers(ctx context.Context, q Query, baseURL string) (object, error) {
	f, start, count, err := q.parse(User)
	if err != nil {
		return nil, err
	}
	page, err := s.Users.List(ctx, f, start, count)
	if err != nil {
		return nil, err
	}
	out := []any{}
	for _, u := range page.Resources {
		j, err := s.userOut(ctx, u, baseURL)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return listResponse(page.TotalResults, start, out), nil
}

func (s *Service) saveUser(ctx context.Context, u *UserResource, baseURL string, create bool) (object, error) {
	if err := unique(ctx, s.Users, userID, "userName", u.UserName, u.ID); err != nil {
		return nil, err
	}
	save := s.Users.Replace
	if create {
		save = s.Users.Create
	}
	if err := save(ctx, u); err != nil {
		return nil, err
	}
	return s.userOut(ctx, u, baseURL)
}

func (s *Service) CreateUser(ctx context.Context, body any, baseURL string) (object, error) {
	o, err := asObject(body)
	if err != nil {
		return nil, err
	}
	at := s.now()
	u, err := ToUser(o, uuid.NewString(), at, at)
	if err != nil {
		return nil, err
	}
	return s.saveUser(ctx, u, baseURL, true)
}

func (s *Service) ReplaceUser(ctx context.Context, id string, body any, baseURL string) (object, error) {
	current, err := s.findUser(ctx, id)
	if err != nil {
		return nil, err
	}
	o, err := asObject(body)
	if err != nil {
		return nil, err
	}
	u, err := ToUser(o, id, current.Created, s.now())
	if err != nil {
		return nil, err
	}
	return s.saveUser(ctx, u, baseURL, false)
}

func (s *Service) PatchUser(ctx context.Context, id string, body any, baseURL string) (object, error) {
	current, err := s.findUser(ctx, id)
	if err != nil {
		return nil, err
	}
	patched, err := ApplyPatch(UserJSON(current, "", nil), body, User)
	if err != nil {
		return nil, err
	}
	u, err := ToUser(patched, id, current.Created, s.now())
	if err != nil {
		return nil, err
	}
	return s.saveUser(ctx, u, baseURL, false)
}

func (s *Service) DeleteUser(ctx context.Context, id string) error {
	if _, err := s.findUser(ctx, id); err != nil {
		return err
	}
	return s.Users.Delete(ctx, id)
}

func (s *Service) GetGroup(ctx context.Context, id, baseURL string) (object, error) {
	g, err := s.findGroup(ctx, id)
	if err != nil {
		return nil, err
	}
	return GroupJSON(g, baseURL), nil
}

func (s *Service) ListGroups(ctx context.Context, q Query, baseURL string) (object, error) {
	f, start, count, err := q.parse(Group)
	if err != nil {
		return nil, err
	}
	page, err := s.Groups.List(ctx, f, start, count)
	if err != nil {
		return nil, err
	}
	out := []any{}
	for _, g := range page.Resources {
		out = append(out, GroupJSON(g, baseURL))
	}
	return listResponse(page.TotalResults, start, out), nil
}

func (s *Service) saveGroup(ctx context.Context, g *GroupResource, baseURL string, create bool) (object, error) {
	if err := unique(ctx, s.Groups, groupID, "displayName", g.DisplayName, g.ID); err != nil {
		return nil, err
	}
	save := s.Groups.Replace
	if create {
		save = s.Groups.Create
	}
	if err := save(ctx, g); err != nil {
		return nil, err
	}
	return GroupJSON(g, baseURL), nil
}

func (s *Service) CreateGroup(ctx context.Context, body any, baseURL string) (object, error) {
	o, err := asObject(body)
	if err != nil {
		return nil, err
	}
	at := s.now()
	g, err := ToGroup(o, uuid.NewString(), at, at)
	if err != nil {
		return nil, err
	}
	return s.saveGroup(ctx, g, baseURL, true)
}

func (s *Service) ReplaceGroup(ctx context.Context, id string, body any, baseURL string) (object, error) {
	current, err := s.findGroup(ctx, id)
	if err != nil {
		return nil, err
	}
	o, err := asObject(body)
	if err != nil {
		return nil, err
	}
	g, err := ToGroup(o, id, current.Created, s.now())
	if err != nil {
		return nil, err
	}
	return s.saveGroup(ctx, g, baseURL, false)
}

func (s *Service) PatchGroup(ctx context.Context, id string, body any, baseURL string) (object, error) {
	current, err := s.findGroup(ctx, id)
	if err != nil {
		return nil, err
	}
	patched, err := ApplyPatch(GroupJSON(current, ""), body, Group)
	if err != nil {
		return nil, err
	}
	g, err := ToGroup(patched, id, current.Created, s.now())
	if err != nil {
		return nil, err
	}
	return s.saveGroup(ctx, g, baseURL, false)
}

func (s *Service) DeleteGroup(ctx context.Context, id string) error {
	if _, err := s.findGroup(ctx, id); err != nil {
		return err
	}
	return s.Groups.Delete(ctx, id)
}

// The discovery documents (RFC 7644, section 4).

func ServiceProviderConfig(baseURL string) object {
	return object{
		"schemas":        []any{"urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"},
		"patch":          object{"supported": true},
		"bulk":           object{"supported": false, "maxOperations": 0, "maxPayloadSize": 0},
		"filter":         object{"supported": true, "maxResults": MaxResults},
		"changePassword": object{"supported": false},
		"sort":           object{"supported": false},
		"etag":           object{"supported": false},
		"authenticationSchemes": []any{object{"type": "oauthbearertoken", "name": "OAuth Bearer Token",
			"description": "An access token with the scim scope."}},
		"meta": object{"resourceType": "ServiceProviderConfig", "location": baseURL + "/ServiceProviderConfig"},
	}
}

func listOf(resources ...any) object { return listResponse(len(resources), 1, resources) }

func resourceType(name, endpoint, schema, baseURL string, extensions []any) object {
	m := object{"schemas": []any{"urn:ietf:params:scim:schemas:core:2.0:ResourceType"}, "id": name, "name": name,
		"endpoint": endpoint, "schema": schema, "meta": object{"resourceType": "ResourceType", "location": baseURL + "/ResourceTypes/" + name}}
	if extensions != nil {
		m["schemaExtensions"] = extensions
	}
	return m
}

func ResourceTypes(baseURL string) object {
	return listOf(
		resourceType("User", "/Users", UserSchema, baseURL, []any{object{"schema": EnterpriseUserSchema, "required": false}}),
		resourceType("Group", "/Groups", GroupSchema, baseURL, nil))
}

func attributeJSON(a Attribute) object {
	mutability, uniqueness := "readWrite", "none"
	if a.ReadOnly {
		mutability = "readOnly"
	}
	if a.Name == "id" {
		uniqueness = "global"
	} else if (a.Name == "userName" || a.Name == "displayName") && a.Required {
		uniqueness = "server"
	}
	m := object{"name": a.Name, "type": a.Type, "multiValued": a.MultiValued, "required": a.Required, "caseExact": a.CaseExact,
		"mutability": mutability, "returned": "default", "uniqueness": uniqueness}
	if a.Sub != nil {
		sub := []any{}
		for _, s := range a.Sub {
			sub = append(sub, attributeJSON(s))
		}
		m["subAttributes"] = sub
	}
	return m
}

func schemaJSON(id, name string, attributes []Attribute, baseURL string) object {
	list := []any{}
	for _, a := range attributes {
		if a.Name != "meta" { // common to every resource (RFC 7643, section 3.1), not part of a schema
			list = append(list, attributeJSON(a))
		}
	}
	return object{"schemas": []any{"urn:ietf:params:scim:schemas:core:2.0:Schema"}, "id": id, "name": name, "attributes": list,
		"meta": object{"resourceType": "Schema", "location": baseURL + "/Schemas/" + id}}
}

func Schemas(baseURL string) object {
	return listOf(
		schemaJSON(UserSchema, "User", Attributes["user"], baseURL),
		schemaJSON(EnterpriseUserSchema, "EnterpriseUser", Attributes["enterpriseUser"], baseURL),
		schemaJSON(GroupSchema, "Group", Attributes["group"], baseURL))
}

// Handler serves the SCIM endpoints of spec/scim.md under BasePath. Errors are the SCIM error body.
type Handler struct {
	Service *Service
	// Authenticate reads the directory's access token: usercontext.Verifier.Bearer, say. Required.
	Authenticate usercontext.Authenticator
	BasePath     string // default /scim/v2
	Scope        string // the scope a caller needs; default scim
}

func writeJSON(w http.ResponseWriter, status int, body object) {
	w.Header().Set("Content-Type", ContentType)
	if status == http.StatusCreated {
		if m, ok := body["meta"].(object); ok {
			if l, ok := m["location"].(string); ok {
				w.Header().Set("Location", l)
			}
		}
	}
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

// ServeHTTP answers a request under BasePath; mount it with mux.Handle(base+"/", h).
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	status, body, err := h.serve(r)
	if err != nil {
		var e *Error
		if !errors.As(err, &e) {
			panic(err) // the application's recovery middleware answers it
		}
		m := object{"schemas": []any{ErrorSchema}, "status": strconv.Itoa(e.Status), "detail": e.Detail}
		setText(m, "scimType", e.ScimType)
		writeJSON(w, e.Status, m)
		return
	}
	if body == nil {
		w.WriteHeader(status)
		return
	}
	writeJSON(w, status, body)
}

func (h *Handler) serve(r *http.Request) (int, object, error) {
	base := strings.TrimSuffix(h.BasePath, "/")
	if base == "" {
		base = "/scim/v2"
	}
	scope := h.Scope
	if scope == "" {
		scope = "scim"
	}
	if r.URL.Path != base && !strings.HasPrefix(r.URL.Path, base+"/") {
		return 0, nil, &Error{404, "", "No such SCIM endpoint."}
	}
	user, err := h.Authenticate(r)
	if err != nil || user == nil {
		return 0, nil, &Error{401, "", "A bearer token is required."}
	}
	if !slices.Contains(user.Scopes, scope) {
		return 0, nil, &Error{403, "", "The token needs the " + scope + " scope."}
	}
	proto := r.Header.Get("X-Forwarded-Proto")
	if proto == "" {
		proto = "http"
		if r.TLS != nil {
			proto = "https"
		}
	}
	baseURL := proto + "://" + r.Host + base
	parts := strings.Split(strings.TrimPrefix(r.URL.Path[len(base):], "/"), "/")
	collection, id := parts[0], ""
	if len(parts) > 1 {
		id = parts[1]
	}
	if len(parts) > 2 {
		return 0, nil, &Error{404, "", "No such SCIM endpoint."}
	}
	ctx := r.Context()
	readBody := func() (any, error) {
		var v any
		b, err := io.ReadAll(r.Body)
		if err == nil {
			err = json.Unmarshal(b, &v)
		}
		if err != nil {
			return nil, &Error{400, "invalidSyntax", "The body is not JSON."}
		}
		return v, nil
	}
	q := r.URL.Query()
	query := Query{Filter: q.Get("filter")}
	query.StartIndex, _ = strconv.Atoi(q.Get("startIndex"))
	if q.Has("count") {
		query.Count, _ = strconv.Atoi(q.Get("count"))
		query.HasCount = true
	}
	s := h.Service
	withBody := func(f func(any) (object, error), status int) (int, object, error) {
		b, err := readBody()
		if err != nil {
			return 0, nil, err
		}
		out, err := f(b)
		return status, out, err
	}
	ok := func(out object, err error) (int, object, error) { return 200, out, err }
	switch {
	case collection == "Users" && id == "" && r.Method == http.MethodGet:
		return ok(s.ListUsers(ctx, query, baseURL))
	case collection == "Users" && id == "" && r.Method == http.MethodPost:
		return withBody(func(b any) (object, error) { return s.CreateUser(ctx, b, baseURL) }, 201)
	case collection == "Users" && r.Method == http.MethodGet:
		return ok(s.GetUser(ctx, id, baseURL))
	case collection == "Users" && r.Method == http.MethodPut:
		return withBody(func(b any) (object, error) { return s.ReplaceUser(ctx, id, b, baseURL) }, 200)
	case collection == "Users" && r.Method == http.MethodPatch:
		return withBody(func(b any) (object, error) { return s.PatchUser(ctx, id, b, baseURL) }, 200)
	case collection == "Users" && r.Method == http.MethodDelete:
		return 204, nil, s.DeleteUser(ctx, id)
	case collection == "Groups" && id == "" && r.Method == http.MethodGet:
		return ok(s.ListGroups(ctx, query, baseURL))
	case collection == "Groups" && id == "" && r.Method == http.MethodPost:
		return withBody(func(b any) (object, error) { return s.CreateGroup(ctx, b, baseURL) }, 201)
	case collection == "Groups" && r.Method == http.MethodGet:
		return ok(s.GetGroup(ctx, id, baseURL))
	case collection == "Groups" && r.Method == http.MethodPut:
		return withBody(func(b any) (object, error) { return s.ReplaceGroup(ctx, id, b, baseURL) }, 200)
	case collection == "Groups" && r.Method == http.MethodPatch:
		return withBody(func(b any) (object, error) { return s.PatchGroup(ctx, id, b, baseURL) }, 200)
	case collection == "Groups" && r.Method == http.MethodDelete:
		return 204, nil, s.DeleteGroup(ctx, id)
	case id == "" && r.Method == http.MethodGet && collection == "ServiceProviderConfig":
		return 200, ServiceProviderConfig(baseURL), nil
	case id == "" && r.Method == http.MethodGet && collection == "ResourceTypes":
		return 200, ResourceTypes(baseURL), nil
	case id == "" && r.Method == http.MethodGet && collection == "Schemas":
		return 200, Schemas(baseURL), nil
	}
	return 0, nil, &Error{404, "", "No such SCIM endpoint."}
}
