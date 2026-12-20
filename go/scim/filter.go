// Package scim holds the SCIM 2.0 rules of spec/scim.md: the filter grammar (RFC 7644, section 3.4.2.2), matching
// resources against it, and PatchOp. Resources are the JSON objects of the protocol. The /scim/v2 endpoints are
// deferred (decision 26).
package scim

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Error is a SCIM error: an HTTP status and a scimType (empty: none).
type Error struct {
	Status   int
	ScimType string
	Detail   string
}

func (e *Error) Error() string { return e.Detail }

func invalidFilter(format string, a ...any) *Error {
	return &Error{400, "invalidFilter", fmt.Sprintf(format, a...)}
}

// Schema URNs.
const (
	UserSchema           = "urn:ietf:params:scim:schemas:core:2.0:User"
	GroupSchema          = "urn:ietf:params:scim:schemas:core:2.0:Group"
	EnterpriseUserSchema = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"
	PatchOpSchema        = "urn:ietf:params:scim:api:messages:2.0:PatchOp"
	ErrorSchema          = "urn:ietf:params:scim:api:messages:2.0:Error"
)

// Kind is the resource a filter or patch applies to.
type Kind string

const (
	User  Kind = "user"
	Group Kind = "group"
)

// Attribute describes one attribute of a resource.
type Attribute struct {
	Name                                       string
	Type                                       string
	MultiValued, Required, ReadOnly, CaseExact bool
	Sub                                        []Attribute
}

var (
	metaAttribute = Attribute{Name: "meta", Type: "complex", ReadOnly: true, CaseExact: true, Sub: []Attribute{
		{Name: "resourceType", Type: "string", ReadOnly: true, CaseExact: true},
		{Name: "created", Type: "dateTime", ReadOnly: true},
		{Name: "lastModified", Type: "dateTime", ReadOnly: true},
		{Name: "location", Type: "reference", ReadOnly: true, CaseExact: true},
	}}
	idAttribute         = Attribute{Name: "id", Type: "string", ReadOnly: true, CaseExact: true}
	externalIDAttribute = Attribute{Name: "externalId", Type: "string", CaseExact: true}

	// Attributes are those a Tars SCIM server keeps.
	Attributes = map[string][]Attribute{
		"user": {idAttribute, externalIDAttribute,
			{Name: "userName", Type: "string", Required: true},
			{Name: "name", Type: "complex", Sub: []Attribute{{Name: "givenName", Type: "string"}, {Name: "familyName", Type: "string"}, {Name: "formatted", Type: "string"}}},
			{Name: "displayName", Type: "string"},
			{Name: "emails", Type: "complex", MultiValued: true, Sub: []Attribute{{Name: "value", Type: "string"}, {Name: "type", Type: "string"}, {Name: "primary", Type: "boolean"}}},
			{Name: "active", Type: "boolean"},
			{Name: "groups", Type: "complex", MultiValued: true, ReadOnly: true, Sub: []Attribute{{Name: "value", Type: "string", ReadOnly: true, CaseExact: true}, {Name: "display", Type: "string", ReadOnly: true}}},
			metaAttribute},
		"enterpriseUser": {
			{Name: "employeeNumber", Type: "string"},
			{Name: "department", Type: "string"},
			{Name: "manager", Type: "complex", Sub: []Attribute{{Name: "value", Type: "string", CaseExact: true}}}},
		"group": {idAttribute, externalIDAttribute,
			{Name: "displayName", Type: "string", Required: true},
			{Name: "members", Type: "complex", MultiValued: true, Sub: []Attribute{{Name: "value", Type: "string", CaseExact: true}, {Name: "display", Type: "string"}}},
			metaAttribute},
	}
)

// Filter is a parsed filter. Op is eq ne co sw ew gt ge lt le (Path, Value), pr (Path), and or (Left, Right),
// not (Inner) or valuePath (Path, Inner).
type Filter struct {
	Op          string
	Path        string
	Value       any // string, float64, bool or nil
	Left, Right *Filter
	Inner       *Filter
}

// MarshalJSON writes the tree as spec/conformance/scim.json does.
func (f *Filter) MarshalJSON() ([]byte, error) {
	m := map[string]any{"op": f.Op}
	switch f.Op {
	case "and", "or":
		m["left"], m["right"] = f.Left, f.Right
	case "not":
		m["filter"] = f.Inner
	case "valuePath":
		m["path"], m["filter"] = f.Path, f.Inner
	case "pr":
		m["path"] = f.Path
	default:
		m["path"], m["value"] = f.Path, f.Value
	}
	return json.Marshal(m)
}

func same(a, b string) bool { return strings.EqualFold(a, b) }

func find(attributes []Attribute, name string) *Attribute {
	for i := range attributes {
		if same(attributes[i].Name, name) {
			return &attributes[i]
		}
	}
	return nil
}

func get(node any, name string) (any, bool) {
	m, ok := node.(map[string]any)
	if !ok {
		return nil, false
	}
	for k, v := range m {
		if same(k, name) {
			return v, true
		}
	}
	return nil, false
}

func keyOf(m map[string]any, name string) string {
	for k := range m {
		if same(k, name) {
			return k
		}
	}
	return name
}

type split struct{ schema, attribute, sub string }

func splitPath(path string) split {
	var s split
	rest := path
	if len(path) >= 4 && same(path[:4], "urn:") {
		colon := strings.LastIndex(path, ":")
		s.schema, rest = path[:colon], path[colon+1:]
	}
	s.attribute, s.sub, _ = strings.Cut(rest, ".")
	return s
}

func isExtension(schema string) bool { return schema != "" && same(schema, EnterpriseUserSchema) }

func under(kind Kind, schema string) []Attribute {
	if schema == "" || (kind == User && same(schema, UserSchema)) || (kind == Group && same(schema, GroupSchema)) {
		return Attributes[string(kind)]
	}
	if kind == User && isExtension(schema) {
		return Attributes["enterpriseUser"]
	}
	return nil
}

var comparisons = []string{"eq", "ne", "co", "sw", "ew", "gt", "ge", "lt", "le"}

type token struct {
	text   string
	quoted bool
}

func tokenize(filter string) ([]token, error) {
	var tokens []token
	for i := 0; i < len(filter); {
		c := filter[i]
		switch {
		case unicode.IsSpace(rune(c)):
			i++
		case strings.IndexByte("()[]", c) >= 0:
			tokens = append(tokens, token{string(c), false})
			i++
		case c == '"':
			end := i + 1
			for end < len(filter) && filter[end] != '"' {
				if filter[end] == '\\' {
					end += 2
				} else {
					end++
				}
			}
			if end >= len(filter) {
				return nil, invalidFilter("A string has no closing quote.")
			}
			var s string
			if err := json.Unmarshal([]byte(filter[i:end+1]), &s); err != nil {
				return nil, invalidFilter("A string is not a valid JSON string.")
			}
			tokens = append(tokens, token{s, true})
			i = end + 1
		default:
			start := i
			for i < len(filter) && !unicode.IsSpace(rune(filter[i])) && strings.IndexByte(`()[]"`, filter[i]) < 0 {
				i++
			}
			tokens = append(tokens, token{filter[start:i], false})
		}
	}
	return tokens, nil
}

// ParseFilter parses a filter; a filter that doesn't parse is a 400 invalidFilter.
func ParseFilter(filter string) (f *Filter, err error) {
	tokens, err := tokenize(filter)
	if err != nil {
		return nil, err
	}
	p := &parser{tokens: tokens}
	defer func() {
		if r := recover(); r != nil {
			if e, ok := r.(*Error); ok {
				f, err = nil, e
				return
			}
			panic(r)
		}
	}()
	tree := p.or()
	if p.at < len(tokens) {
		panic(invalidFilter("Unexpected '%s'.", p.peek()))
	}
	return tree, nil
}

type parser struct {
	tokens []token
	at     int
}

func (p *parser) peek() string {
	if p.at < len(p.tokens) {
		return p.tokens[p.at].text
	}
	return "end"
}
func (p *parser) isWord(w string) bool {
	return p.at < len(p.tokens) && !p.tokens[p.at].quoted && same(p.tokens[p.at].text, w)
}
func (p *parser) next() token {
	if p.at >= len(p.tokens) {
		panic(invalidFilter("The filter ends too early."))
	}
	p.at++
	return p.tokens[p.at-1]
}
func (p *parser) expect(w string) {
	if !p.isWord(w) {
		panic(invalidFilter("Expected '%s', found '%s'.", w, p.peek()))
	}
	p.at++
}
func (p *parser) or() *Filter {
	left := p.and()
	for p.isWord("or") {
		p.at++
		left = &Filter{Op: "or", Left: left, Right: p.and()}
	}
	return left
}
func (p *parser) and() *Filter {
	left := p.unary()
	for p.isWord("and") {
		p.at++
		left = &Filter{Op: "and", Left: left, Right: p.unary()}
	}
	return left
}
func (p *parser) unary() *Filter {
	if p.isWord("not") {
		p.at++
		p.expect("(")
		inner := p.or()
		p.expect(")")
		return &Filter{Op: "not", Inner: inner}
	}
	if p.isWord("(") {
		p.at++
		inner := p.or()
		p.expect(")")
		return inner
	}
	path := p.next()
	if path.quoted || strings.Contains("()[]", path.text) {
		panic(invalidFilter("Expected an attribute, found '%s'.", path.text))
	}
	if p.isWord("[") {
		p.at++
		inner := p.or()
		p.expect("]")
		return &Filter{Op: "valuePath", Path: path.text, Inner: inner}
	}
	op := p.next()
	name := strings.ToLower(op.text)
	if !op.quoted && name == "pr" {
		return &Filter{Op: "pr", Path: path.text}
	}
	if op.quoted || !slices.Contains(comparisons, name) {
		panic(invalidFilter("'%s' is not an operator.", op.text))
	}
	return &Filter{Op: name, Path: path.text, Value: value(p.next())}
}

func value(t token) any {
	if t.quoted {
		return t.text
	}
	switch strings.ToLower(t.text) {
	case "true":
		return true
	case "false":
		return false
	case "null":
		return nil
	}
	if n, err := strconv.ParseFloat(t.text, 64); err == nil {
		return n
	}
	panic(invalidFilter("'%s' is not a value: a string needs quotes.", t.text))
}

// Path is a parsed PATCH path: attribute, an optional value filter and an optional sub-attribute.
type Path struct {
	Schema, Attribute, Sub string
	Filter                 *Filter
}

var attributeName = regexp.MustCompile(`^[A-Za-z0-9_$-]+$`)

// ParsePath parses a PATCH path; one that doesn't parse is a 400 invalidPath.
func ParsePath(path string) (Path, error) {
	fail := func(detail string) (Path, error) {
		return Path{}, &Error{400, "invalidPath", fmt.Sprintf("The path '%s' doesn't parse: %s", path, detail)}
	}
	name := func(n string) bool { return attributeName.MatchString(n) }
	open := strings.IndexByte(path, '[')
	if open < 0 {
		s := splitPath(path)
		if !name(s.attribute) || (s.sub != "" && !name(s.sub)) || strings.HasSuffix(path, ".") {
			return fail("not an attribute name")
		}
		return Path{Schema: s.schema, Attribute: s.attribute, Sub: s.sub}, nil
	}
	closeAt, quoted := -1, false
	for i := open + 1; i < len(path); i++ {
		if path[i] == '\\' && quoted {
			i++
		} else if path[i] == '"' {
			quoted = !quoted
		} else if path[i] == ']' && !quoted {
			closeAt = i
			break
		}
	}
	if closeAt < 0 {
		return fail("the value filter has no ']'")
	}
	head := splitPath(path[:open])
	if head.sub != "" {
		return fail("a value filter follows an attribute, not a sub-attribute")
	}
	tail := path[closeAt+1:]
	if tail != "" && tail[0] != '.' {
		return fail("only a sub-attribute may follow a value filter")
	}
	f, err := ParseFilter(path[open+1 : closeAt])
	if err != nil {
		return fail(err.Error())
	}
	sub := strings.TrimPrefix(tail, ".")
	if !name(head.attribute) || (tail != "" && !name(sub)) {
		return fail("not an attribute name")
	}
	return Path{Schema: head.schema, Attribute: head.attribute, Filter: f, Sub: sub}, nil
}

func resolve(path string, kind Kind, parent *Attribute) (*Attribute, *Attribute, error) {
	unknown := invalidFilter("'%s' is not an attribute of this resource.", path)
	if parent != nil {
		a := find(parent.Sub, path)
		if a == nil {
			return nil, nil, unknown
		}
		return a, nil, nil
	}
	s := splitPath(path)
	a := find(under(kind, s.schema), s.attribute)
	if a == nil {
		return nil, nil, unknown
	}
	if s.sub == "" {
		return a, nil, nil
	}
	sub := find(a.Sub, s.sub)
	if sub == nil {
		return nil, nil, unknown
	}
	return a, sub, nil
}

// CheckFilter reports a filter naming an attribute the resource doesn't have (400 invalidFilter).
func CheckFilter(f *Filter, kind Kind, parent *Attribute) error {
	switch f.Op {
	case "and", "or":
		if err := CheckFilter(f.Left, kind, parent); err != nil {
			return err
		}
		return CheckFilter(f.Right, kind, parent)
	case "not":
		return CheckFilter(f.Inner, kind, parent)
	case "valuePath":
		if parent != nil {
			return invalidFilter("'%s' is not an attribute of this resource.", f.Path)
		}
		a, sub, err := resolve(f.Path, kind, nil)
		if err != nil {
			return err
		}
		if sub != nil || a.Sub == nil {
			return invalidFilter("'%s' takes no value filter.", f.Path)
		}
		return CheckFilter(f.Inner, kind, a)
	}
	_, _, err := resolve(f.Path, kind, parent)
	return err
}

func container(resource map[string]any, path string) map[string]any {
	if isExtension(splitPath(path).schema) {
		m, _ := get(resource, EnterpriseUserSchema)
		c, _ := m.(map[string]any)
		return c
	}
	return resource
}

// Matches reports whether a resource (or, with parent, one value of a multi-valued attribute) matches a checked
// filter.
func Matches(f *Filter, node map[string]any, kind Kind, parent *Attribute) bool {
	switch f.Op {
	case "and":
		return Matches(f.Left, node, kind, parent) && Matches(f.Right, node, kind, parent)
	case "or":
		return Matches(f.Left, node, kind, parent) || Matches(f.Right, node, kind, parent)
	case "not":
		return !Matches(f.Inner, node, kind, parent)
	case "valuePath":
		items, _ := get(container(node, f.Path), splitPath(f.Path).attribute)
		a, _, err := resolve(f.Path, kind, nil)
		list, ok := items.([]any)
		if err != nil || !ok {
			return false
		}
		return slices.ContainsFunc(list, func(i any) bool {
			m, ok := i.(map[string]any)
			return ok && Matches(f.Inner, m, kind, a)
		})
	}
	values, caseExact, typ := leaves(node, f.Path, kind, parent)
	switch {
	case f.Op == "pr":
		return slices.ContainsFunc(values, func(v any) bool { return v != "" })
	case f.Value == nil:
		return (f.Op == "eq" && len(values) == 0) || (f.Op == "ne" && len(values) > 0)
	case f.Op == "ne":
		return !slices.ContainsFunc(values, func(v any) bool { return holds(v, "eq", f.Value, caseExact, typ) })
	}
	return slices.ContainsFunc(values, func(v any) bool { return holds(v, f.Op, f.Value, caseExact, typ) })
}

func holds(leaf any, op string, value any, caseExact bool, typ string) bool {
	var order int
	switch v := value.(type) {
	case string:
		l, ok := leaf.(string)
		if !ok {
			return false
		}
		a, errA := time.Parse(time.RFC3339Nano, l)
		b, errB := time.Parse(time.RFC3339Nano, v)
		if typ == "dateTime" && errA == nil && errB == nil {
			order = a.Compare(b)
			break
		}
		if !caseExact {
			l, v = strings.ToLower(l), strings.ToLower(v)
		}
		switch op {
		case "co":
			return strings.Contains(l, v)
		case "sw":
			return strings.HasPrefix(l, v)
		case "ew":
			return strings.HasSuffix(l, v)
		}
		order = strings.Compare(l, v)
	case float64:
		l, ok := leaf.(float64)
		if !ok {
			return false
		}
		order = cmpFloat(l, v)
	case bool:
		l, ok := leaf.(bool)
		return ok && op == "eq" && l == v
	default:
		return false
	}
	switch op {
	case "eq":
		return order == 0
	case "gt":
		return order > 0
	case "ge":
		return order >= 0
	case "lt":
		return order < 0
	case "le":
		return order <= 0
	}
	return false
}

func cmpFloat(a, b float64) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// The values a path reaches: a multi-valued complex attribute without a sub-attribute compares its "value"s.
func leaves(node map[string]any, path string, kind Kind, parent *Attribute) ([]any, bool, string) {
	a, sub, err := resolve(path, kind, parent)
	if err != nil {
		return nil, false, ""
	}
	subName := ""
	var v any
	if parent != nil {
		v, _ = get(node, path)
	} else {
		subName = splitPath(path).sub
		v, _ = get(container(node, path), splitPath(path).attribute)
	}
	target := a
	if sub != nil {
		target = sub
	} else if a.MultiValued && a.Sub != nil {
		if s := find(a.Sub, "value"); s != nil {
			target = s
		}
	}
	var values []any
	if list, ok := v.([]any); ok {
		for _, i := range list {
			switch {
			case subName != "":
				x, _ := get(i, subName)
				values = append(values, x)
			case a.Sub != nil:
				x, _ := get(i, "value")
				values = append(values, x)
			default:
				values = append(values, i)
			}
		}
	} else if subName != "" {
		x, _ := get(v, subName)
		values = append(values, x)
	} else {
		values = append(values, v)
	}
	values = slices.DeleteFunc(values, func(x any) bool { return x == nil })
	return values, target.CaseExact || a.Name == "meta", target.Type
}
