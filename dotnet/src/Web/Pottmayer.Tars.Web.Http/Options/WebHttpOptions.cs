namespace Pottmayer.Tars.Web.Http.Options;

/// <summary>
/// Configures framework-agnostic HTTP response behavior.
/// </summary>
public sealed class WebHttpOptions
{
    /// <summary>Gets the configuration section name.</summary>
    public const string SectionName = "Tars:Web:Http";
    /// <summary>Gets the error message used when validation fails.</summary>
    public const string ValidationErrorMessage = "Invalid WebHttpOptions.";

    /// <summary>
    /// Wraps successful responses in the <c>{ success, data, traceId }</c> envelope. Off by default:
    /// the spec answers a success with the resource itself. Errors are always Problem Details.
    /// </summary>
    public bool UseEnvelope { get; set; } = false;
    /// <summary>
    /// How errors are written: <see cref="HttpErrorFormat.ProblemDetails"/> (RFC 9457, the default) or
    /// <see cref="HttpErrorFormat.Envelope"/>, the Tars error envelope
    /// <c>{ success, errorCode, errorMessage, fieldErrors, traceId }</c>.
    /// </summary>
    public HttpErrorFormat ErrorFormat { get; set; } = HttpErrorFormat.ProblemDetails;
    /// <summary>Gets whether envelopes and Problem Details include the request's trace ID.</summary>
    public bool IncludeTraceId { get; set; } = false;

    /// <summary>Determines whether the options are valid.</summary>
    public bool IsValid() => Enum.IsDefined(ErrorFormat);
}

/// <summary>How error responses are written.</summary>
public enum HttpErrorFormat
{
    /// <summary>RFC 9457 Problem Details as <c>application/problem+json</c>. The spec's format.</summary>
    ProblemDetails,

    /// <summary>The Tars error envelope as <c>application/json</c>, for clients that still read it.</summary>
    Envelope
}
