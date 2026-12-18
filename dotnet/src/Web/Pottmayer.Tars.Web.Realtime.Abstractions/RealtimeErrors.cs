using Pottmayer.Tars.Core.Primitives.Outcomes;

namespace Pottmayer.Tars.Web.Realtime.Abstractions;

/// <summary>The errors of spec/realtime.md.</summary>
public static class RealtimeErrors
{
    public static readonly Error InvalidMessage =
        Error.Validation("Tars.Realtime.InvalidMessage", "The message is not a valid realtime request.");

    public static readonly Error UnknownMessage =
        Error.NotFound("Tars.Realtime.UnknownMessage", "The message type is not handled.");
}
