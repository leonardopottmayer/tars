using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Security.Identity.Options;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.Interactions;
using Pottmayer.Tars.Security.Identity.Provider.Saml.Options;

namespace Pottmayer.Tars.Security.Identity.Provider.Saml.AspNetCore.Endpoints;

/// <summary>The SAML identity provider's endpoints of spec/saml.md: metadata and single sign-on.</summary>
public static class SamlEndpoints
{
    public const string MetadataContentType = "application/samlmetadata+xml";

    private const string PendingKind = "saml_request";
    private const string SeenKind = "saml_request_id";
    private const string PendingParameter = "request";

    /// <summary>
    /// Maps <see cref="SamlOptions.MetadataPath"/> and <see cref="SamlOptions.SsoPath"/>. Needs <c>AddTarsSamlOptions</c>, an
    /// <see cref="ISamlEngine"/> (<c>AddTarsSamlITfoxtecEngine</c>), the provider's interactions and stores
    /// (<c>AddTarsIdentityProvider…</c>), its session scheme (<c>AddTarsIdentityProviderSession</c>), the identity's options
    /// for the issuer, an <see cref="IProviderUserService"/> and a <see cref="TimeProvider"/>.
    /// </summary>
    public static IEndpointRouteBuilder MapTarsSamlEndpoints(this IEndpointRouteBuilder app)
    {
        var options = app.ServiceProvider.GetRequiredService<IOptions<SamlOptions>>().Value;
        app.MapGet(options.MetadataPath, Metadata).AllowAnonymous().ExcludeFromDescription();
        app.MapGet(options.SsoPath, SsoGetAsync).AllowAnonymous().ExcludeFromDescription();
        app.MapPost(options.SsoPath, SsoPostAsync).AllowAnonymous().DisableAntiforgery().ExcludeFromDescription();
        return app;
    }

    /// <summary>A request accepted, waiting for the user or for the browser's GET.</summary>
    private sealed record Pending(string EntityId, string AcsUrl, string? RequestId, string? RelayState, bool ForceAuthn, bool IsPassive, bool InvalidNameIdPolicy = false);

    private sealed record Context(HttpContext Http, SamlOptions Options, string EntityId, string SsoUrl, ISamlEngine Engine,
        InteractionService Interactions, IArtifactStore Artifacts, IProviderUserService Users, TimeProvider Time);

    private static IResult Metadata(HttpContext http, IOptions<SamlOptions> options, IOptions<SecurityIdentityOptions> identity, ISamlEngine engine)
    {
        var o = options.Value;
        var issuer = identity.Value.Jwt.Issuer.TrimEnd('/');
        var xml = engine.CreateMetadata(new SamlMetadata(issuer + o.MetadataPath, issuer + o.SsoPath, o.WantAuthnRequestsSigned, SamlNameIdFormats.All), SamlCertificates.Signing(o));
        return Results.Text(xml, MetadataContentType, Encoding.UTF8);
    }

    private static async Task<IResult> SsoGetAsync(HttpContext http, IServiceProvider services)
    {
        var c = Create(http, services);
        var query = http.Request.Query;

        if (query[InteractionService.Parameter].ToString() is { Length: > 0 } interactionId)
            return await ResumeAsync(c, interactionId);

        if (query[PendingParameter].ToString() is { Length: > 0 } pendingId)
            return await TakeAsync(c, pendingId) is { } taken ? await ContinueAsync(c, taken) : Refuse("The request is unknown, expired or already used.");

        if (query["sp"].ToString() is { Length: > 0 } entityId)
        {
            var sp = c.Options.ServiceProviders.FirstOrDefault(s => s.EntityId == entityId);
            if (sp is not { AllowIdpInitiated: true })
                return Refuse("IdP-initiated sign-in is off for this service provider.");
            return await ContinueAsync(c, new Pending(sp.EntityId, DefaultAcs(sp), null, Relay(query["RelayState"]), false, false));
        }

        if (query["SAMLRequest"].ToString() is not { Length: > 0 } samlRequest)
            return Refuse("No SAMLRequest.");
        string xml;
        try { xml = SamlRequests.Inflate(samlRequest); }
        catch (FormatException e) { return Refuse(e.Message); }

        var (pending, error) = await AcceptAsync(c, xml, Relay(query["RelayState"]),
            cert => SamlRequests.VerifyRedirectSignature(http.Request.QueryString.Value ?? "", cert));
        return pending is null ? Refuse(error!) : await ContinueAsync(c, pending);
    }

    // The SP's form POST is cross-site, so the provider's Lax cookies don't come with it: the request is accepted here
    // and the browser comes back with a GET, which brings them.
    private static async Task<IResult> SsoPostAsync(HttpContext http, IServiceProvider services)
    {
        var c = Create(http, services);
        if (!http.Request.HasFormContentType)
            return Refuse("No SAMLRequest.");
        var form = await http.Request.ReadFormAsync(http.RequestAborted);
        if (form["SAMLRequest"].ToString() is not { Length: > 0 } samlRequest)
            return Refuse("No SAMLRequest.");
        string xml;
        try { xml = SamlRequests.Decode(samlRequest); }
        catch (FormatException e) { return Refuse(e.Message); }

        var (pending, error) = await AcceptAsync(c, xml, Relay(form["RelayState"]), cert => c.Engine.VerifyPostSignature(xml, cert));
        if (pending is null)
            return Refuse(error!);
        var id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        await SaveAsync(c, id, pending, c.Options.RequestLifetime);
        return Results.Redirect($"{c.SsoUrl}?{PendingParameter}={id}");
    }

    /// <summary>The checks before the ACS URL is trusted; a failure is an error page, never a post to the SP.</summary>
    private static async Task<(Pending? Pending, string? Error)> AcceptAsync(Context c, string xml, string? relayState, Func<System.Security.Cryptography.X509Certificates.X509Certificate2, bool> verify)
    {
        SamlAuthnRequest request;
        try { request = SamlRequests.Parse(xml); }
        catch (FormatException e) { return (null, e.Message); }

        var sp = c.Options.ServiceProviders.FirstOrDefault(s => s.EntityId == request.Issuer);
        if (sp is null)
            return (null, "Unknown service provider.");

        string? acs = request switch
        {
            { AssertionConsumerServiceUrl: { } url } => sp.AssertionConsumerServices.Any(a => a.Url == url) ? url : null,
            { AssertionConsumerServiceIndex: { } index } => sp.AssertionConsumerServices.FirstOrDefault(a => a.Index == index)?.Url,
            _ => DefaultAcs(sp),
        };
        if (acs is null)
            return (null, "Unknown Assertion Consumer Service.");
        if (request.Destination is not null && request.Destination != c.SsoUrl)
            return (null, "The Destination is not this endpoint.");

        var now = c.Time.GetUtcNow();
        if ((now - request.IssueInstant).Duration() > c.Options.RequestLifetime)
            return (null, "The request is too old or from the future.");

        if (sp.RequireSignedRequests && !verify(SamlCertificates.Of(sp)!))
            return (null, "The request's signature is missing or invalid.");

        // ponytail: look-then-save, so two racing copies of one request may both pass; an atomic insert in the store closes that.
        var seen = $"{SeenKind}:{request.Issuer}:{request.Id}";
        if (await c.Artifacts.FindAsync(seen, c.Http.RequestAborted) is { } previous && previous.ExpiresAt > now)
            return (null, "The request was already used.");
        await c.Artifacts.SaveAsync(new ProviderArtifact { Id = seen, Kind = SeenKind, ClientId = sp.EntityId, CreatedAt = now, ExpiresAt = now + 2 * c.Options.RequestLifetime }, c.Http.RequestAborted);

        // Accepted: a NameIDPolicy the SP may not use is answered at its ACS URL.
        var badPolicy = request.NameIdFormat is { } format && format != SamlNameIdFormats.Unspecified && format != sp.NameIdFormat;
        return (new Pending(sp.EntityId, acs, request.Id, relayState, request.ForceAuthn, request.IsPassive, badPolicy), null);
    }

    private static async Task<IResult> ContinueAsync(Context c, Pending pending)
    {
        var sp = c.Options.ServiceProviders.First(s => s.EntityId == pending.EntityId);
        if (pending.InvalidNameIdPolicy)
            return Post(c, pending, Error(c, pending, SamlStatuses.Requester, SamlStatuses.InvalidNameIdPolicy));
        var session = await Provider.AspNetCore.ProviderSession.ReadAsync(c.Http);
        var needsLogin = session is null || pending.ForceAuthn;
        if (!needsLogin)
            return await IssueAsync(c, pending, session!.Subject, session.AuthTime, session.Amr);
        if (pending.IsPassive)
            return Post(c, pending, Error(c, pending, SamlStatuses.Responder, SamlStatuses.NoPassive));

        var client = new ProviderClient { ClientId = sp.EntityId, ClientName = sp.DisplayName ?? sp.EntityId, FirstParty = true };
        var browserKey = Provider.AspNetCore.ProviderSession.GetOrCreateBrowserKey(c.Http);
        var started = await c.Interactions.StartAsync(browserKey, client, [], [], c.SsoUrl, forceConsent: false, cancellationToken: c.Http.RequestAborted);
        await SaveAsync(c, started.Interaction.Id, pending, c.Options.RequestLifetime + (started.Interaction.ExpiresAt - c.Time.GetUtcNow()));
        return Results.Redirect(started.RedirectTo);
    }

    private static async Task<IResult> ResumeAsync(Context c, string interactionId)
    {
        var done = await c.Interactions.TakeCompletedAsync(interactionId, Provider.AspNetCore.ProviderSession.BrowserKey(c.Http), c.Http.RequestAborted);
        var pending = done is null ? null : await TakeAsync(c, interactionId);
        if (done is null || pending is null)
            return Refuse("The interaction is unknown, expired or already used.");
        if (done.Aborted)
            return Post(c, pending, Error(c, pending, SamlStatuses.Responder, SamlStatuses.AuthnFailed));
        return await IssueAsync(c, pending, done.Subject!, done.AuthTime ?? c.Time.GetUtcNow(), done.Amr);
    }

    private static async Task<IResult> IssueAsync(Context c, Pending pending, string subject, DateTimeOffset authTime, IReadOnlyList<string> amr)
    {
        var sp = c.Options.ServiceProviders.First(s => s.EntityId == pending.EntityId);
        var user = await c.Users.FindAsync(subject, c.Http.RequestAborted);
        if (user is not { IsActive: true })
            return Post(c, pending, Error(c, pending, SamlStatuses.Responder, SamlStatuses.RequestDenied));

        var nameId = sp.NameIdFormat == SamlNameIdFormats.EmailAddress ? Text(user.Claims.GetValueOrDefault("email")).FirstOrDefault() : subject;
        if (nameId is null)
            return Post(c, pending, Error(c, pending, SamlStatuses.Responder, SamlStatuses.InvalidNameIdPolicy));

        var now = c.Time.GetUtcNow();
        var response = Base(c, pending) with
        {
            Assertion = new SamlAssertion
            {
                Id = NewId(),
                NameId = nameId,
                NameIdFormat = sp.NameIdFormat,
                Audience = sp.EntityId,
                NotBefore = now - c.Options.ClockSkew,
                NotOnOrAfter = now + c.Options.ResponseLifetime,
                AuthnInstant = authTime,
                SessionIndex = NewId(),
                AuthnContextClassRef = SamlAuthnContexts.For(amr),
                Attributes = sp.Attributes
                    .Select(a => new SamlAttribute(string.IsNullOrEmpty(a.Value) ? a.Key : a.Value, Text(user.Claims.GetValueOrDefault(a.Key)).ToList()))
                    .Where(a => a.Values.Count > 0)
                    .ToList(),
            },
            SignResponse = sp.SignResponse,
        };
        return Post(c, pending, response);
    }

    private static SamlResponse Base(Context c, Pending pending) => new()
    {
        Id = NewId(),
        Issuer = c.EntityId,
        Destination = pending.AcsUrl,
        InResponseTo = pending.RequestId,
        IssueInstant = c.Time.GetUtcNow(),
    };

    private static SamlResponse Error(Context c, Pending pending, string status, string subStatus)
        => Base(c, pending) with
        {
            Status = status,
            SubStatus = subStatus,
            SignResponse = c.Options.ServiceProviders.First(s => s.EntityId == pending.EntityId).SignResponse,
        };

    /// <summary>The HTTP-POST binding: an auto-submitting form to the ACS URL.</summary>
    private static IResult Post(Context c, Pending pending, SamlResponse response)
    {
        var xml = c.Engine.CreateResponse(response, SamlCertificates.Signing(c.Options), c.Options.SignatureAlgorithm);
        var html = HtmlEncoder.Default;
        var relay = pending.RelayState is null ? "" : $"<input type=\"hidden\" name=\"RelayState\" value=\"{html.Encode(pending.RelayState)}\"/>";
        c.Http.Response.Headers.CacheControl = "no-store";
        return Results.Content(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Signing in</title></head><body onload=\"document.forms[0].submit()\">"
            + $"<form method=\"post\" action=\"{html.Encode(pending.AcsUrl)}\">"
            + $"<input type=\"hidden\" name=\"SAMLResponse\" value=\"{Convert.ToBase64String(Encoding.UTF8.GetBytes(xml))}\"/>{relay}"
            + "<noscript><button type=\"submit\">Continue</button></noscript></form></body></html>",
            "text/html", Encoding.UTF8);
    }

    private static IResult Refuse(string reason) => Results.Text($"The SAML request was refused: {reason}", "text/plain", Encoding.UTF8, StatusCodes.Status400BadRequest);

    private static Task SaveAsync(Context c, string id, Pending pending, TimeSpan lifetime)
        => c.Artifacts.SaveAsync(new ProviderArtifact
        {
            Id = $"{PendingKind}:{id}",
            Kind = PendingKind,
            ClientId = pending.EntityId,
            CreatedAt = c.Time.GetUtcNow(),
            ExpiresAt = c.Time.GetUtcNow() + lifetime,
            Payload = JsonSerializer.Serialize(pending),
        }, c.Http.RequestAborted);

    private static async Task<Pending?> TakeAsync(Context c, string id)
    {
        var artifact = await c.Artifacts.FindAsync($"{PendingKind}:{id}", c.Http.RequestAborted);
        if (artifact is not { Kind: PendingKind, Payload: not null } || artifact.ExpiresAt <= c.Time.GetUtcNow())
            return null;
        await c.Artifacts.DeleteAsync(artifact.Id, c.Http.RequestAborted);
        return JsonSerializer.Deserialize<Pending>(artifact.Payload);
    }

    private static Context Create(HttpContext http, IServiceProvider services)
    {
        var options = services.GetRequiredService<IOptions<SamlOptions>>().Value;
        var issuer = services.GetRequiredService<IOptions<SecurityIdentityOptions>>().Value.Jwt.Issuer.TrimEnd('/');
        return new Context(http, options, issuer + options.MetadataPath, issuer + options.SsoPath, services.GetRequiredService<ISamlEngine>(),
            services.GetRequiredService<InteractionService>(), services.GetRequiredService<IArtifactStore>(),
            services.GetRequiredService<IProviderUserService>(), services.GetRequiredService<TimeProvider>());
    }

    private static string DefaultAcs(SamlServiceProviderOptions sp)
        => (sp.AssertionConsumerServices.FirstOrDefault(a => a.IsDefault) ?? sp.AssertionConsumerServices[0]).Url;

    private static string? Relay(Microsoft.Extensions.Primitives.StringValues value) => value.Count == 0 ? null : value.ToString();

    private static string NewId() => "_" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));

    private static IEnumerable<string> Text(object? value) => value switch
    {
        null => [],
        string s => [s],
        bool b => [b ? "true" : "false"],
        JsonElement { ValueKind: JsonValueKind.Array } e => e.EnumerateArray().Select(x => x.ToString()),
        JsonElement e => [e.ToString()],
        IEnumerable<object?> items => items.SelectMany(Text),
        IFormattable f => [f.ToString(null, CultureInfo.InvariantCulture)],
        _ => [value.ToString()!],
    };
}
