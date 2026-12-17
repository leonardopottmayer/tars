using System.Text;
using Pottmayer.Tars.Security.Signatures;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;

namespace Pottmayer.Tars.Web.Http.Signatures;

/// <summary>Signs with the algorithm of the key, found in the <see cref="SignatureAlgorithmCatalog"/>.</summary>
public sealed class HttpMessageSigner(SignatureAlgorithmCatalog algorithms) : IHttpMessageSigner
{
    public HttpMessageSignature Sign(HttpSignatureMessage message, HttpSignatureInput input, SignatureKey key)
    {
        if (input.Algorithm is { } alg && alg != key.Algorithm)
            throw new InvalidOperationException($"The alg parameter '{alg}' is not the algorithm of the key '{key.Id}' ({key.Algorithm}).");
        var signatureBase = HttpSignatureBase.Build(message, input);
        var signature = algorithms.Get(key.Algorithm).Sign(Encoding.ASCII.GetBytes(signatureBase), key);
        return new HttpMessageSignature(
            $"{input.Label}={input.Serialize()}",
            $"{input.Label}=:{Convert.ToBase64String(signature)}:",
            signatureBase);
    }
}
