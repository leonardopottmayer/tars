using Pottmayer.Tars.Security.Signatures.Abstractions;
namespace Pottmayer.Tars.Web.Http.Signatures.Abstractions;

/// <summary>
/// The parts of an HTTP message a signature can cover: a request has a method and a target URI, a response has a
/// status; both have header fields, in the order they were sent.
/// </summary>
public sealed record HttpSignatureMessage
{
    /// <summary>The request method, as sent.</summary>
    public string? Method { get; init; }

    /// <summary>The request's full target URI, as sent (not normalized, so <c>@query</c> keeps its encoding).</summary>
    public string? TargetUri { get; init; }

    /// <summary>The response status code.</summary>
    public int? Status { get; init; }

    /// <summary>The header fields, name and value, in order. Names are compared without case.</summary>
    public IReadOnlyList<KeyValuePair<string, string>> Headers { get; init; } = [];

    /// <summary>A request message.</summary>
    public static HttpSignatureMessage Request(string method, string targetUri, IEnumerable<KeyValuePair<string, string>> headers)
        => new() { Method = method, TargetUri = targetUri, Headers = [.. headers] };

    /// <summary>A response message.</summary>
    public static HttpSignatureMessage Response(int status, IEnumerable<KeyValuePair<string, string>> headers)
        => new() { Status = status, Headers = [.. headers] };
}

/// <summary>
/// One signature's input (RFC 9421, section 4.1): its label, the covered components in order, each written as it is
/// in <c>signature-input</c> (<c>"@method"</c>, <c>"@query-param";name="id"</c>, <c>"content-type"</c>), and the
/// parameters in order, each a <see cref="long"/> or a <see cref="string"/>.
/// </summary>
public sealed record HttpSignatureInput(
    string Label,
    IReadOnlyList<string> Components,
    IReadOnlyList<KeyValuePair<string, object>> Parameters)
{
    /// <summary>The <c>created</c> parameter, unix seconds.</summary>
    public long? Created => Number("created");

    /// <summary>The <c>expires</c> parameter, unix seconds.</summary>
    public long? Expires => Number("expires");

    /// <summary>The <c>keyid</c> parameter.</summary>
    public string? KeyId => Text("keyid");

    /// <summary>The <c>alg</c> parameter.</summary>
    public string? Algorithm => Text("alg");

    /// <summary>The value without the label: the inner list and its parameters, as <c>@signature-params</c> has it.</summary>
    public string Serialize()
        => $"({string.Join(' ', Components)})"
           + string.Concat(Parameters.Select(p => p.Value is string s ? $";{p.Key}=\"{s}\"" : $";{p.Key}={p.Value}"));

    private long? Number(string name) => Parameters.FirstOrDefault(p => p.Key == name).Value is long n ? n : null;
    private string? Text(string name) => Parameters.FirstOrDefault(p => p.Key == name).Value as string;
}

/// <summary>A signature made over a message: the header values to send, with their label, and the signed base.</summary>
/// <param name="SignatureInput">The <c>signature-input</c> value: <c>label=(...);created=...</c>.</param>
/// <param name="Signature">The <c>signature</c> value: <c>label=:base64:</c>.</param>
/// <param name="SignatureBase">The signature base that was signed.</param>
public sealed record HttpMessageSignature(string SignatureInput, string Signature, string SignatureBase);

/// <summary>What a verifier requires of a signature.</summary>
public sealed record HttpSignatureVerificationPolicy
{
    /// <summary>The label of the signature to check.</summary>
    public required string Label { get; init; }

    /// <summary>Components the signature must cover, written as in <c>signature-input</c>.</summary>
    public IReadOnlyList<string> RequiredComponents { get; init; } = [];

    /// <summary>How far <c>created</c> may be from now, before or after. Default 5 minutes.</summary>
    public TimeSpan Tolerance { get; init; } = TimeSpan.FromMinutes(5);

    /// <summary>The algorithms accepted; <c>null</c> accepts every registered one.</summary>
    public IReadOnlyCollection<string>? AllowedAlgorithms { get; init; }

    /// <summary>The keys trusted for this check; <c>null</c> uses the registered <see cref="ISignatureKeyResolver"/>.</summary>
    public ISignatureKeyResolver? Keys { get; init; }
}

/// <summary>How a verification ended.</summary>
public enum HttpSignatureOutcome
{
    /// <summary>The signature verifies and meets the policy.</summary>
    Valid,

    /// <summary>The signature is missing, malformed, unknown, not allowed, or doesn't verify.</summary>
    Invalid,

    /// <summary>The signature is outside the time window: <c>created</c> too far from now, or past <c>expires</c>.</summary>
    OutOfTime,
}

/// <summary>The result of a verification: the outcome, why it failed, and the key that verified it.</summary>
public sealed record HttpSignatureVerification(HttpSignatureOutcome Outcome, string? Reason = null, SignatureKey? Key = null)
{
    /// <summary>Whether the signature is valid.</summary>
    public bool IsValid => Outcome == HttpSignatureOutcome.Valid;
}
