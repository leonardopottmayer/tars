namespace Pottmayer.Tars.Messaging.Abstractions;

/// <summary>
/// Header names with a meaning of their own. A wire format that has a dedicated field for one of them
/// (the spec's <c>correlationId</c> and <c>tenantKey</c>) moves the value there instead of carrying it
/// as a plain header.
/// </summary>
public static class IntegrationEventHeaders
{
    /// <summary>The correlation id of the request or flow that produced the event.</summary>
    public const string CorrelationId = "correlation-id";

    /// <summary>The tenant the event belongs to.</summary>
    public const string TenantKey = "tenant-key";
}
