// Package authorization checks permissions as spec/permissions.md says: keys module.resource.action declared in
// code, grant patterns (exact, resource.*, module.*, *), roles ∪ allows − denies, resolved per subject from a store
// and cached; API keys bounded by what they list; a feature flag per permission.
package authorization

import (
	"fmt"
	"strings"
)

// IsValidKey reports whether key is exactly three non-blank segments without *.
func IsValidKey(key string) bool {
	segs := strings.Split(key, ".")
	if len(segs) != 3 {
		return false
	}
	for _, s := range segs {
		if strings.TrimSpace(s) == "" || strings.Contains(s, "*") {
			return false
		}
	}
	return true
}

// Matches reports whether the grant pattern covers key: exact, "prefix.*" at any depth, or "*".
func Matches(pattern, key string) bool {
	if pattern == "*" {
		return true
	}
	if p, ok := strings.CutSuffix(pattern, ".*"); ok {
		return strings.HasPrefix(key, p+".")
	}
	return pattern == key
}

// IsGranted reports whether some allow covers key and no deny does.
func IsGranted(key string, allowed, denied []string) bool {
	ok := false
	for _, p := range allowed {
		ok = ok || Matches(p, key)
	}
	for _, p := range denied {
		if Matches(p, key) {
			return false
		}
	}
	return ok
}

// Definition is one declared permission.
type Definition struct {
	Key, Module, Resource, Action string
	Feature                       string   // the feature flag the permission sits behind, if any
	Requires                      []string // module.resource.read, for actions other than read when it is declared
}

// Catalog is the permissions a service declares.
type Catalog struct {
	Definitions []Definition
	byKey       map[string]*Definition
}

// Find is the definition of key, or nil.
func (c *Catalog) Find(key string) *Definition { return c.byKey[key] }

// Builder declares permissions: b.Module("finances", "").Resource("cards", "").CRUD().Actions("close").
type Builder struct {
	module, moduleFeature, resource, resourceFeature string
	defs                                             []Definition
	err                                              error
}

// Module starts a module; feature, when not empty, puts its permissions behind a feature flag.
func (b *Builder) Module(name, feature string) *Builder {
	b.module, b.moduleFeature, b.resource = name, feature, ""
	return b
}

// Resource starts a resource of the current module.
func (b *Builder) Resource(name, feature string) *Builder {
	if b.module == "" && b.err == nil {
		b.err = fmt.Errorf("authorization: resource %q is declared before any module", name)
	}
	b.resource, b.resourceFeature = name, feature
	return b
}

// CRUD declares read, create, update and delete.
func (b *Builder) CRUD() *Builder { return b.Actions("read", "create", "update", "delete") }

// Actions declares actions of the current resource.
func (b *Builder) Actions(names ...string) *Builder {
	for _, a := range names {
		if b.err != nil {
			return b
		}
		if b.module == "" || b.resource == "" {
			b.err = fmt.Errorf("authorization: declare a module and a resource before their actions")
			return b
		}
		key := b.module + "." + b.resource + "." + a
		if !IsValidKey(key) {
			b.err = fmt.Errorf("authorization: permission key %q is not module.resource.action", key)
			return b
		}
		for _, d := range b.defs {
			if d.Key == key {
				b.err = fmt.Errorf("authorization: permission %q is declared twice", key)
				return b
			}
		}
		feature := b.resourceFeature
		if feature == "" {
			feature = b.moduleFeature
		}
		b.defs = append(b.defs, Definition{Key: key, Module: b.module, Resource: b.resource, Action: a, Feature: feature})
	}
	return b
}

// Build is the catalog, or the first declaration error.
func (b *Builder) Build() (*Catalog, error) {
	if b.err != nil {
		return nil, b.err
	}
	c := &Catalog{Definitions: b.defs, byKey: map[string]*Definition{}}
	for i := range c.Definitions {
		d := &c.Definitions[i]
		read := d.Module + "." + d.Resource + ".read"
		if d.Action != "read" {
			for _, o := range c.Definitions {
				if o.Key == read {
					d.Requires = []string{read}
				}
			}
		}
		c.byKey[d.Key] = d
	}
	return c, nil
}
