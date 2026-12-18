using System.Text;
using Pottmayer.Tars.Security.Signatures;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;

namespace Pottmayer.Tars.Web.Http.Signatures;

/// <summary>
/// Verifies in the order spec/webhooks.md gives: the label, the key, the covered components, the time window, the
/// content digest, then the signature. The first failing step decides the outcome. The keys are the policy's, or the
/// registered <see cref="ISignatureKeyResolver"/> when the policy has none.
/// </summary>
public sealed class HttpMessageVerifier(
    SignatureAlgorithmCatalog algorithms,
    TimeProvider time,
    ISignatureKeyResolver? keys = null) : IHttpMessageVerifier
{
    public async ValueTask<HttpSignatureVerification> VerifyAsync(
        HttpSignatureMessage message,
        ReadOnlyMemory<byte> body,
        HttpSignatureVerificationPolicy policy,
        CancellationToken cancellationToken = default)
    {
        var inputField = Field(message, "signature-input");
        var signatureField = Field(message, "signature");
        if (inputField is null || signatureField is null)
            return Invalid("The signature-input or signature field is missing.");

        Dictionary<string, object> inputs, signatures;
        try
        {
            inputs = StructuredFieldReader.ReadDictionary(inputField);
            signatures = StructuredFieldReader.ReadDictionary(signatureField);
        }
        catch (FormatException e)
        {
            return Invalid($"A signature field is malformed: {e.Message}");
        }
        if (inputs.GetValueOrDefault(policy.Label) is not StructuredFieldReader.InnerList list
            || signatures.GetValueOrDefault(policy.Label) is not byte[] signature)
            return Invalid($"The label '{policy.Label}' is not in both signature-input and signature.");
        var input = new HttpSignatureInput(policy.Label, list.Items, list.Parameters);

        var trusted = policy.Keys ?? keys
            ?? throw new InvalidOperationException("No keys to verify with: register an ISignatureKeyResolver (AddTarsSignatureKeys) or set the policy's Keys.");
        if (input.KeyId is not { } keyId || await trusted.FindAsync(keyId, cancellationToken) is not { } key)
            return Invalid("The key is missing or not trusted.");
        if (input.Algorithm is { } alg && alg != key.Algorithm)
            return Invalid($"The alg parameter '{alg}' is not the key's algorithm.");
        if (policy.AllowedAlgorithms is { } allowed && !allowed.Contains(key.Algorithm))
            return Invalid($"The algorithm '{key.Algorithm}' is not allowed.");
        if (algorithms.Find(key.Algorithm) is not { } algorithm)
            return Invalid($"The algorithm '{key.Algorithm}' is not registered.");

        if (policy.RequiredComponents.FirstOrDefault(c => !input.Components.Contains(c)) is { } uncovered)
            return Invalid($"The component {uncovered} is required but not covered.");

        if (input.Created is not { } created)
            return Invalid("The created parameter is missing.");
        var now = time.GetUtcNow().ToUnixTimeSeconds();
        if (Math.Abs(now - created) > (long)policy.Tolerance.TotalSeconds)
            return new HttpSignatureVerification(HttpSignatureOutcome.OutOfTime, "created is outside the tolerance.");
        if (input.Expires is { } expires && now >= expires)
            return new HttpSignatureVerification(HttpSignatureOutcome.OutOfTime, "The signature expired.");

        if (input.Components.Contains("\"content-digest\"")
            && (Field(message, "content-digest") is not { } digest || !ContentDigest.Matches(digest, body.Span)))
            return Invalid("The content digest does not match the body.");

        string signatureBase;
        try
        {
            signatureBase = HttpSignatureBase.Build(message, input);
        }
        catch (HttpSignatureException e)
        {
            return Invalid(e.Message);
        }
        return algorithm.Verify(Encoding.ASCII.GetBytes(signatureBase), signature, key)
            ? new HttpSignatureVerification(HttpSignatureOutcome.Valid, Key: key)
            : Invalid("The signature does not verify.");
    }

    private static string? Field(HttpSignatureMessage message, string name)
    {
        var values = message.Headers.Where(h => string.Equals(h.Key, name, StringComparison.OrdinalIgnoreCase)).Select(h => h.Value).ToList();
        return values.Count == 0 ? null : string.Join(", ", values);
    }

    private static HttpSignatureVerification Invalid(string reason) => new(HttpSignatureOutcome.Invalid, reason);
}
