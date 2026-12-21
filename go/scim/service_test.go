package scim_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"github.com/leonardopottmayer/tars/go/scim"
	"github.com/leonardopottmayer/tars/go/usercontext"
)

func TestEndpoints(t *testing.T) {
	h := &scim.Handler{
		Service: &scim.Service{Users: scim.NewMemoryUsers(), Groups: scim.NewMemoryGroups()},
		// The directory's token: here just its scopes.
		Authenticate: func(r *http.Request) (*usercontext.User, error) {
			scope := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if scope == "" {
				return nil, nil
			}
			return &usercontext.User{ID: "entra", Scopes: []string{scope}}, nil
		},
	}
	mux := http.NewServeMux()
	mux.Handle("/scim/v2/", h)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	base := srv.URL + "/scim/v2"
	call := func(method, path string, body any, token string) (*http.Response, map[string]any) {
		var r *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		} else {
			r = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, base+path, r)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		json.NewDecoder(res.Body).Decode(&out)
		return res, out
	}
	filter := func(f string) string { return "?filter=" + url.QueryEscape(f) }

	res, user := call("POST", "/Users", map[string]any{"schemas": []string{scim.UserSchema}, "userName": "Ana@Example.com", "externalId": "e-1", "active": "True", "nickName": "ignored"}, "scim")
	id, _ := user["id"].(string)
	if res.StatusCode != 201 || res.Header.Get("Content-Type") != scim.ContentType || res.Header.Get("Location") != base+"/Users/"+id ||
		user["active"] != true || user["nickName"] != nil || user["meta"].(map[string]any)["resourceType"] != "User" {
		t.Fatal(res.StatusCode, res.Header, user)
	}
	res, dup := call("POST", "/Users", map[string]any{"userName": "ana@example.com"}, "scim")
	if want := map[string]any{"schemas": []any{scim.ErrorSchema}, "status": "409", "scimType": "uniqueness", "detail": "userName is already taken."}; res.StatusCode != 409 || !reflect.DeepEqual(dup, want) {
		t.Fatal(res.StatusCode, dup)
	}
	if _, found := call("GET", "/Users"+filter(`userName eq "ANA@example.com"`), nil, "scim"); found["totalResults"] != 1.0 || found["startIndex"] != 1.0 || found["itemsPerPage"] != 1.0 {
		t.Fatal(found)
	}
	if _, found := call("GET", "/Users"+filter(`externalId eq "E-1"`), nil, "scim"); found["totalResults"] != 0.0 {
		t.Fatal(found)
	}
	_, group := call("POST", "/Groups", map[string]any{"displayName": "Engineering"}, "scim")
	_, patched := call("PATCH", "/Groups/"+group["id"].(string), map[string]any{"schemas": []string{scim.PatchOpSchema},
		"Operations": []any{map[string]any{"op": "Add", "path": "members", "value": []any{map[string]any{"value": id}}}}}, "scim")
	if !reflect.DeepEqual(patched["members"], []any{map[string]any{"value": id}}) {
		t.Fatal(patched)
	}
	if _, got := call("GET", "/Users/"+id, nil, "scim"); !reflect.DeepEqual(got["groups"], []any{map[string]any{"value": group["id"], "display": "Engineering"}}) {
		t.Fatal(got)
	}
	call("PATCH", "/Users/"+id, map[string]any{"schemas": []string{scim.PatchOpSchema}, "Operations": []any{map[string]any{"op": "replace", "path": "active", "value": false}}}, "scim")
	if _, got := call("GET", "/Users/"+id, nil, "scim"); got["active"] != false {
		t.Fatal(got)
	}
	if res, _ := call("DELETE", "/Users/"+id, nil, "scim"); res.StatusCode != 204 {
		t.Fatal(res.StatusCode)
	}
	if res, _ := call("GET", "/Users/"+id, nil, "scim"); res.StatusCode != 404 {
		t.Fatal(res.StatusCode)
	}

	if _, bad := call("GET", "/Users"+filter(`nickName eq "a"`), nil, "scim"); bad["status"] != "400" || bad["scimType"] != "invalidFilter" {
		t.Fatal(bad)
	}
	if _, spc := call("GET", "/ServiceProviderConfig", nil, "scim"); spc["filter"].(map[string]any)["maxResults"] != 1000.0 || spc["bulk"].(map[string]any)["supported"] != false {
		t.Fatal(spc)
	}
	if _, schemas := call("GET", "/Schemas", nil, "scim"); schemas["totalResults"] != 3.0 {
		t.Fatal(schemas)
	}
	if res, _ := call("GET", "/Users", nil, ""); res.StatusCode != 401 {
		t.Fatal(res.StatusCode)
	}
	if res, _ := call("GET", "/Users", nil, "openid"); res.StatusCode != 403 {
		t.Fatal(res.StatusCode)
	}
}

func TestMemoryStoreUniqueness(t *testing.T) {
	store := scim.NewMemoryUsers()
	ctx := t.Context()
	if err := store.Create(ctx, &scim.UserResource{ID: "a", UserName: "Racer", Active: true}); err != nil {
		t.Fatal(err)
	}
	if err := store.Create(ctx, &scim.UserResource{ID: "b", UserName: "racer"}); err == nil {
		t.Fatal("a second Racer was stored")
	}
	if err := store.Replace(ctx, &scim.UserResource{ID: "a", UserName: "RACER"}); err != nil {
		t.Fatal(err) // its own name, in another case
	}
}
