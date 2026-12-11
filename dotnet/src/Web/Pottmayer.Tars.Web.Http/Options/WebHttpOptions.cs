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
    /// <summary>Gets whether envelopes and Problem Details include the request's trace ID.</summary>
    public bool IncludeTraceId { get; set; } = false;

    /// <summary>Determines whether the options are valid.</summary>
    /// <returns><c>true</c> because all current values are valid.</returns>
    public bool IsValid() => true;
}
