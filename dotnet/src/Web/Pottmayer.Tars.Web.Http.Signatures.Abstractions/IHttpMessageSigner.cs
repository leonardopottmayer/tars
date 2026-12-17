using Pottmayer.Tars.Security.Signatures.Abstractions;
namespace Pottmayer.Tars.Web.Http.Signatures.Abstractions;

/// <summary>Signs an HTTP message as RFC 9421 says.</summary>
public interface IHttpMessageSigner
{
    /// <summary>
    /// Builds the signature base of <paramref name="message"/> for <paramref name="input"/> and signs it with
    /// <paramref name="key"/>. Throws when a covered component can't be read from the message.
    /// </summary>
    HttpMessageSignature Sign(HttpSignatureMessage message, HttpSignatureInput input, SignatureKey key);
}

/// <summary>Verifies an RFC 9421 signature carried by an HTTP message.</summary>
public interface IHttpMessageVerifier
{
    /// <summary>
    /// Checks the signature labelled <see cref="HttpSignatureVerificationPolicy.Label"/> in the message's
    /// <c>signature-input</c> and <c>signature</c> against <paramref name="policy"/>, and the body against
    /// <c>content-digest</c> when that field is covered.
    /// </summary>
    ValueTask<HttpSignatureVerification> VerifyAsync(
        HttpSignatureMessage message,
        ReadOnlyMemory<byte> body,
        HttpSignatureVerificationPolicy policy,
        CancellationToken cancellationToken = default);
}
