# Multitenancy

```go
tenants := multitenancy.Resolution{Sources: []multitenancy.Source{
    multitenancy.ClaimSource(""),               // tenant_key, from usercontext: mount after its middleware
    multitenancy.HeaderSource(""),              // X-Tenant-Key
    multitenancy.SubdomainSource("app.example.com"),
}}
handler = usercontext.Middleware(auth, web.Options{}.WriteError)(tenants.Middleware(web.Options{}.WriteError)(mux))

t, err := multitenancy.Require(ctx) // 400 Tars.TenantRequired without one
multitenancy.SetHeader(ctx, req.Header) // X-Tenant-Key on an outgoing call
```

Every source is read; two that name different tenants answer 403 `Tars.TenantMismatch` before any handler runs.
`Resolution.Load` builds the tenant (code, properties) from its key. The messaging bus carries the tenant in
`tenantkey`; caching and rate limits key by it.
