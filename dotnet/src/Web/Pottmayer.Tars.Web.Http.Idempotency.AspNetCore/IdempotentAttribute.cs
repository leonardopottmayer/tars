namespace Pottmayer.Tars.Web.Http.Idempotency.AspNetCore;

/// <summary>
/// Makes an endpoint honour Idempotency-Key: a retry with the same key gets the first response again, without running
/// the operation twice. On a controller or action, or through <c>WithIdempotency()</c> on a minimal API endpoint.
/// Needs <c>UseTarsIdempotency()</c> in the pipeline.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class IdempotentAttribute : Attribute
{
    /// <summary>When true (the default), a request without the header is refused with <c>Tars.IdempotencyKeyMissing</c>;
    /// when false, it runs as usual.</summary>
    public bool Required { get; init; } = true;
}
