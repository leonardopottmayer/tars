package scim

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

func syntax(format string, a ...any) *Error {
	return &Error{400, "invalidSyntax", fmt.Sprintf(format, a...)}
}

func clone(v any) any {
	b, _ := json.Marshal(v)
	var out any
	_ = json.Unmarshal(b, &out)
	return out
}

func valueOf(node any) (string, bool) {
	v := node
	if m, ok := node.(map[string]any); ok {
		v, _ = get(m, "value")
	}
	s, ok := v.(string)
	return s, ok
}

// ApplyPatch applies a PatchOp request body ({"Operations": [...]}) to a copy of the resource. All or nothing: on an
// error the resource is untouched. Ops are case-insensitive; read-only and unknown attributes are skipped.
func ApplyPatch(resource map[string]any, request any, kind Kind) (map[string]any, error) {
	ops, _ := get(request, "Operations")
	operations, ok := ops.([]any)
	if !ok {
		return nil, syntax("A PatchOp needs an Operations list.")
	}
	patched := clone(resource).(map[string]any)
	for _, operation := range operations {
		o, _ := get(operation, "op")
		op, ok := o.(string)
		if !ok {
			return nil, syntax("Every operation needs an op.")
		}
		name := strings.ToLower(op)
		if name != "add" && name != "replace" && name != "remove" {
			return nil, syntax("'%s' is not add, replace or remove.", op)
		}
		p, hasPath := get(operation, "path")
		path, isString := p.(string)
		v, _ := get(operation, "value")
		if err := apply(patched, name, path, hasPath && isString, clone(v), kind); err != nil {
			return nil, err
		}
	}
	return patched, nil
}

func apply(resource map[string]any, op, path string, hasPath bool, value any, kind Kind) error {
	if !hasPath {
		if op == "remove" {
			return &Error{400, "noTarget", "remove needs a path."}
		}
		attrs, ok := value.(map[string]any)
		if !ok {
			return syntax("Without a path, the value is an object of attributes.")
		}
		for name, attribute := range attrs {
			// An extension as a whole is each of its attributes.
			if ext, ok := attribute.(map[string]any); ok && isExtension(name) {
				for k, v := range ext {
					if err := apply(resource, op, name+":"+k, true, v, kind); err != nil {
						return err
					}
				}
			} else if err := apply(resource, op, name, true, attribute, kind); err != nil {
				return err
			}
		}
		return nil
	}

	target, err := ParsePath(path)
	if err != nil {
		return err
	}
	definition := find(under(kind, target.Schema), target.Attribute)
	if definition == nil || definition.ReadOnly {
		return nil
	}
	if target.Filter != nil {
		if err := CheckFilter(target.Filter, kind, definition); err != nil {
			return &Error{400, "invalidPath", err.Error()}
		}
	}
	var sub *Attribute
	if target.Sub != "" {
		if sub = find(definition.Sub, target.Sub); sub == nil {
			return nil
		}
	}
	if op == "remove" && definition.Required && target.Filter == nil && sub == nil {
		return &Error{400, "mutability", definition.Name + " is required."}
	}

	extension := isExtension(target.Schema)
	c := resource
	if extension {
		e, _ := get(resource, EnterpriseUserSchema)
		c, _ = e.(map[string]any)
		if c == nil {
			if op == "remove" {
				return nil
			}
			c = map[string]any{}
			resource[EnterpriseUserSchema] = c
		}
	}
	key := keyOf(c, definition.Name)
	switch {
	case target.Filter != nil:
		err = filtered(c, key, op, target.Filter, sub, value, kind, definition)
	case sub != nil:
		subAttribute(c, key, op, sub.Name, value)
	default:
		whole(c, key, op, value, definition)
	}
	if extension && len(c) == 0 {
		delete(resource, keyOf(resource, EnterpriseUserSchema))
	}
	return err
}

func whole(c map[string]any, key, op string, value any, attribute *Attribute) {
	existing, _ := c[key].([]any)
	if op == "remove" {
		// With a value list, only the values with those "value"s go: how Entra and Okta remove group members.
		if removed, ok := value.([]any); ok && existing != nil {
			kept := slices.DeleteFunc(existing, func(i any) bool {
				v, _ := valueOf(i)
				return slices.ContainsFunc(removed, func(r any) bool { w, _ := valueOf(r); return w == v })
			})
			if len(kept) == 0 {
				delete(c, key)
			} else {
				c[key] = kept
			}
		} else {
			delete(c, key)
		}
		return
	}
	if attribute.MultiValued {
		values, ok := value.([]any)
		if !ok {
			values = []any{value}
		}
		if op == "replace" || existing == nil {
			c[key] = values
			return
		}
		for _, v := range values {
			w, isValue := valueOf(v)
			if v != nil && !slices.ContainsFunc(existing, func(i any) bool { x, ok := valueOf(i); return ok && isValue && x == w }) {
				existing = append(existing, v)
			}
		}
		c[key] = existing
		return
	}
	current, isObject := c[key].(map[string]any)
	changes, valueIsObject := value.(map[string]any)
	if attribute.Sub != nil && isObject && valueIsObject {
		for name, change := range changes {
			n := name
			if a := find(attribute.Sub, name); a != nil {
				n = a.Name
			}
			current[keyOf(current, n)] = change
		}
		return
	}
	c[key] = value
}

func subAttribute(c map[string]any, key, op, sub string, value any) {
	var targets []map[string]any
	switch existing := c[key].(type) {
	case []any:
		for _, i := range existing {
			if m, ok := i.(map[string]any); ok {
				targets = append(targets, m)
			}
		}
	case map[string]any:
		targets = []map[string]any{existing}
	default:
		if op != "remove" {
			m := map[string]any{}
			c[key] = m
			targets = []map[string]any{m}
		}
	}
	for _, t := range targets {
		if op == "remove" {
			delete(t, keyOf(t, sub))
		} else {
			t[keyOf(t, sub)] = clone(value)
		}
	}
	if m, ok := c[key].(map[string]any); ok && len(m) == 0 {
		delete(c, key)
	}
}

func filtered(c map[string]any, key, op string, f *Filter, sub *Attribute, value any, kind Kind, attribute *Attribute) error {
	items, _ := c[key].([]any)
	var kept []any
	hits := 0
	for _, i := range items {
		hit, ok := i.(map[string]any)
		if !ok || !Matches(f, hit, kind, attribute) {
			kept = append(kept, i)
			continue
		}
		hits++
		switch {
		case sub != nil && op == "remove":
			delete(hit, keyOf(hit, sub.Name))
		case sub != nil:
			hit[keyOf(hit, sub.Name)] = clone(value)
		case op == "remove":
			continue // dropped
		default:
			changes, ok := value.(map[string]any)
			if !ok {
				return syntax("A value filter without a sub-attribute takes an object value.")
			}
			if op == "replace" {
				clear(hit)
			}
			for name, change := range changes {
				hit[keyOf(hit, name)] = clone(change)
			}
		}
		kept = append(kept, hit)
	}
	if hits == 0 && op != "remove" {
		return &Error{400, "noTarget", "The value filter matches no value."}
	}
	if len(kept) == 0 {
		delete(c, key)
	} else if items != nil {
		c[key] = kept
	}
	return nil
}
