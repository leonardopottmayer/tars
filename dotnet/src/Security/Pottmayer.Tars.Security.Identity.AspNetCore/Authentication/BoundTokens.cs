using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Pottmayer.Tars.Security.Identity.Abstractions.Stores;
using Pottmayer.Tars.Security.Identity.ProofOfPossession;

namespace Pottmayer.Tars.Security.Identity.AspNetCore.Authentication;

/// <summary>
/// The resource server's side of sender-constrained tokens (spec/identity-provider.md): a token with <c>cnf.jkt</c>
/// comes as <c>Authorization: DPoP</c> with a proof of that key; one with <c>cnf.x5t#S256</c> over a connection
/// with that client certificate.
/// </summary>
internal static class BoundTokens
{
    public const string DpopPrefix = "DPoP ";
    private static readonly TimeSpan ProofLifetime = TimeSpan.FromSeconds(60);

    /// <summary>The token of an <c>Authorization: DPoP</c> header, or null.</summary>
    public static string? DpopToken(HttpRequest request)
    {
        var auth = request.Headers.Authorization.ToString();
        return auth.StartsWith(DpopPrefix, StringComparison.OrdinalIgnoreCase) ? auth[DpopPrefix.Length..].Trim() : null;
    }

    /// <summary>Why the request does not hold the token's key, or null when it does (or the token is not bound).</summary>
    public static async Task<string?> CheckAsync(HttpContext http, JsonWebToken token)
    {
        if (!token.TryGetClaim("cnf", out var claim))
            return null;
        using var document = JsonDocument.Parse(claim.Value);
        var cnf = document.RootElement;
        if (cnf.ValueKind != JsonValueKind.Object)
            return "The token's cnf is not an object.";

        if (cnf.TryGetProperty("x5t#S256", out var x5t))
        {
            var certificate = await http.Connection.GetClientCertificateAsync(http.RequestAborted).ConfigureAwait(false);
            if (certificate is null || ClientCertificates.Thumbprint(certificate) != x5t.GetString())
                return "The token is bound to a client certificate this connection does not present.";
        }

        if (cnf.TryGetProperty("jkt", out var jkt))
        {
            if (DpopToken(http.Request) != token.EncodedToken)
                return "A DPoP-bound token must come in an Authorization: DPoP header.";
            var proof = http.Request.Headers["DPoP"].ToString();
            if (string.IsNullOrEmpty(proof))
                return "The request has no DPoP proof.";

            var now = http.RequestServices.GetRequiredService<TimeProvider>().GetUtcNow();
            var url = new Uri(http.Request.GetEncodedUrl());
            var result = await DpopProofs.ValidateAsync(proof, http.Request.Method, url, now, ProofLifetime, token.EncodedToken).ConfigureAwait(false);
            if (!result.IsValid)
                return result.Error;
            if (result.Jkt != jkt.GetString())
                return "The DPoP proof is signed by another key than the token's.";
            var replays = http.RequestServices.GetRequiredService<IDpopReplayStore>();
            if (!await replays.TryUseAsync(result.Jti!, now + ProofLifetime + ProofLifetime, http.RequestAborted).ConfigureAwait(false))
                return "The DPoP proof was already used.";
        }

        return null;
    }
}
