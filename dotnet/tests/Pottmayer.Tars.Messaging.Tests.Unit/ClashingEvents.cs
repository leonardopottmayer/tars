using Pottmayer.Tars.Messaging.Abstractions;

// Two events in different namespaces that claim the same name, "tests.clash" — the case the
// registry has to reject at startup instead of silently dropping one of them.
//
// Internal on purpose: an assembly scan uses GetExportedTypes, and a public pair here would make
// every scan of this test assembly throw. Tests that need them pass the types explicitly.

namespace Duplicated
{
    [IntegrationEventName("tests.clash")]
    internal sealed record Clash(Guid EventId, DateTimeOffset OccurredAt) : IIntegrationEvent;
}

namespace AlsoDuplicated
{
    [IntegrationEventName("tests.clash")]
    internal sealed record Clash(Guid EventId, DateTimeOffset OccurredAt) : IIntegrationEvent;
}
