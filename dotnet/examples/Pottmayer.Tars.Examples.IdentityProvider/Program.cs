using System.Collections.Specialized;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Encodings.Web;
using ITfoxtec.Identity.Saml2;
using ITfoxtec.Identity.Saml2.Schemas;
using ITfoxtec.Identity.Saml2.Schemas.Metadata;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.Options;
using Pottmayer.Tars.Core.Localization.DI;
using Pottmayer.Tars.Security.Identity.DI;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;
using Pottmayer.Tars.Security.Identity.Provider.AspNetCore.DI;
using Pottmayer.Tars.Security.Identity.Provider.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.DI;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.DI;
using Pottmayer.Tars.Security.Identity.Provider.OpenIddict.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.Saml.AspNetCore.Endpoints;
using Pottmayer.Tars.Security.Identity.Provider.Saml.DI;
using Pottmayer.Tars.Security.Identity.Provider.Saml.ITfoxtec.DI;
using Pottmayer.Tars.Web.Http.DI;

// An app that is an OAuth 2.1 / OpenID Connect provider and a SAML identity provider, composed piece by piece as
// dotnet/docs/security/identity-provider shows. It also stands for the applications on the other side of
// node/examples/identity-provider's provider: an API that takes its tokens (GET /api/me) and a SAML SP (/sp/*).
var builder = WebApplication.CreateBuilder(args);
var services = builder.Services;
builder.Host.UseDefaultServiceProvider(o => { o.ValidateOnBuild = true; o.ValidateScopes = true; });

// Example keys, new on every start: a real application keeps its token key, SAML key and certificate, and
// encryption key in its secrets.
using var tokenKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
using var samlKey = RSA.Create(2048);
var samlCertificate = new CertificateRequest("CN=tars-example-idp", samlKey, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)
    .CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(1));
builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
{
    ["Tars:Security:Identity:Jwt:Keys:0:KeyId"] = "example",
    ["Tars:Security:Identity:Jwt:Keys:0:PrivateKeyPem"] = tokenKey.ExportPkcs8PrivateKeyPem(),
    ["Tars:Security:IdentityProvider:EncryptionKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
    ["Tars:Security:IdentityProvider:Saml:SigningCertificatePem"] = samlCertificate.ExportCertificatePem(),
    ["Tars:Security:IdentityProvider:Saml:SigningKeyPem"] = samlKey.ExportPkcs8PrivateKeyPem(),
});
// The issuer comes from the environment (Tars__Security__Identity__Jwt__Issuer), after the keys: it is this app's URL.
builder.Configuration.AddEnvironmentVariables();

// The provider (Tars:Security:IdentityProvider), its stores in memory.
services.AddSingleton(TimeProvider.System);
builder.AddTarsIdentityOptions();
builder.AddTarsIdentityProviderOptions();
services.AddTarsLocalization();
services.AddTarsDefaultHttpErrorMapper();
services.AddTarsIdentityInMemoryDpopReplayStore();
services.AddTarsIdentityProviderInMemoryClientStore();
services.AddTarsIdentityProviderInMemoryConsentStore();
services.AddTarsIdentityProviderInMemoryArtifactStore();
services.AddSingleton<IProviderUserService, Users>();
services.AddTarsIdentityProviderClientIdMetadataDocumentHttpClient();
services.AddTarsIdentityProviderClientIdMetadataDocumentFetcher();
services.AddTarsIdentityProviderClientDirectory();
services.AddTarsIdentityProviderClientRegistration();
services.AddTarsIdentityProviderInteractions();
// Plain HTTP on the loopback only, for the interop test: never in production.
services.AddTarsIdentityProviderOpenIddict(server => server.UseAspNetCore().DisableTransportSecurityRequirement());

// SAML (Tars:Security:IdentityProvider:Saml).
builder.AddTarsSamlOptions();
services.AddTarsSamlITfoxtecEngine();

// The example's own sign-in is a header, X-Example-User: the user named there is signed in. Never do this in an
// application; it stands for the application's login page. "node" takes the tokens of the Node provider.
services.AddAuthentication(ExampleUser.Scheme)
    .AddScheme<AuthenticationSchemeOptions, ExampleUser>(ExampleUser.Scheme, null)
    .AddTarsIdentityProviderSession()
    .AddJwtBearer("node", o =>
    {
        o.Authority = builder.Configuration["Example:NodeIssuer"];
        o.Audience = builder.Configuration["Example:NodeAudience"];
        o.RequireHttpsMetadata = false;
        o.MapInboundClaims = false;
    });
services.AddAuthorization();
services.AddHttpClient();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapTarsIdentityProviderProtocolEndpoints();
app.MapTarsIdentityProviderInteractionEndpoints();
app.MapTarsIdentityProviderRegistrationEndpoint();
app.MapTarsSamlEndpoints();

// An API that takes the Node provider's access tokens.
app.MapGet("/api/me", (ClaimsPrincipal user) => new
{
    sub = user.FindFirstValue("sub"),
    client_id = user.FindFirstValue("client_id"),
    scope = user.FindFirstValue("scope"),
}).RequireAuthorization(new Microsoft.AspNetCore.Authorization.AuthorizeAttribute { AuthenticationSchemes = "node" });

// A SAML SP (ITfoxtec) that signs in through the Node identity provider: /sp/login sends the browser there, /sp/acs
// reads what comes back.
app.MapGet("/sp/login", async (HttpContext context, IHttpClientFactory http) =>
{
    var config = await SpConfiguration(context, http);
    var binding = new Saml2RedirectBinding();
    binding.SetRelayStateQuery(new Dictionary<string, string> { ["returnUrl"] = "/home" });
    binding.Bind(new Saml2AuthnRequest(config) { AssertionConsumerServiceUrl = new Uri($"{Origin(context)}/sp/acs") });
    return Results.Redirect(binding.RedirectLocation.OriginalString);
});
app.MapPost("/sp/acs", async (HttpContext context, IHttpClientFactory http) =>
{
    var config = await SpConfiguration(context, http);
    var form = await context.Request.ReadFormAsync();
    var request = new ITfoxtec.Identity.Saml2.Http.HttpRequest
    {
        Method = "POST",
        Form = new NameValueCollection { ["SAMLResponse"] = form["SAMLResponse"], ["RelayState"] = form["RelayState"] },
    };
    var binding = new Saml2PostBinding();
    var response = new Saml2AuthnResponse(config);
    binding.ReadSamlResponse(request, response);
    if (response.Status != Saml2StatusCodes.Success)
        return Results.BadRequest(new { status = response.Status.ToString() });
    binding.Unbind(request, response); // checks the signature, the issuer, the audience and the times
    return Results.Ok(new
    {
        nameId = response.NameId.Value,
        relayState = binding.GetRelayStateQuery()["returnUrl"],
        attributes = response.ClaimsIdentity.Claims.Where(c => c.Type is "email" or "name").ToDictionary(c => c.Type, c => c.Value),
    });
});

app.Run();

static string Origin(HttpContext context) => $"{context.Request.Scheme}://{context.Request.Host}";

// The Node identity provider read from its metadata, on every call: an example, not a cache.
static async Task<Saml2Configuration> SpConfiguration(HttpContext context, IHttpClientFactory http)
{
    var settings = context.RequestServices.GetRequiredService<IConfiguration>();
    var config = new Saml2Configuration
    {
        Issuer = settings["Example:SpEntityId"],
        CertificateValidationMode = System.ServiceModel.Security.X509CertificateValidationMode.None, // self-signed, pinned by the metadata
        RevocationMode = X509RevocationMode.NoCheck,
    };
    config.AllowedAudienceUris.Add(config.Issuer);
    var metadataXml = await http.CreateClient().GetStringAsync($"{settings["Example:NodeIssuer"]}/saml/metadata");
    var idp = new EntityDescriptor().ReadIdPSsoDescriptor(metadataXml);
    config.AllowedIssuer = idp.EntityId;
    config.SingleSignOnDestination = idp.IdPSsoDescriptor.SingleSignOnServices.First(s => s.Binding.OriginalString == ProtocolBindings.HttpRedirect.OriginalString).Location;
    config.SignatureValidationCertificates.AddRange(idp.IdPSsoDescriptor.SigningCertificates);
    return config;
}

/// <summary>The example's users: anyone, with an e-mail and a name made from the subject.</summary>
internal sealed class Users : IProviderUserService
{
    public Task<ProviderUser?> FindAsync(string subject, CancellationToken cancellationToken = default)
        => Task.FromResult<ProviderUser?>(new ProviderUser(subject, true, new Dictionary<string, object?>
        {
            ["email"] = $"{subject}@example.com",
            ["email_verified"] = true,
            ["name"] = $"User {subject}",
        }));
}

/// <summary>The example's sign-in, reduced to a header.</summary>
internal sealed class ExampleUser(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string Scheme = "example";

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Headers.TryGetValue("X-Example-User", out var user))
            return Task.FromResult(AuthenticateResult.NoResult());
        var identity = new ClaimsIdentity([new Claim("sub", user.ToString()), new Claim("amr", "pwd")], Scheme);
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme)));
    }
}
