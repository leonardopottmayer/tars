using Microsoft.AspNetCore.Http;
using Pottmayer.Tars.Web.Realtime.Abstractions;

namespace Pottmayer.Tars.Web.Realtime.AspNetCore;

/// <summary>One realtime endpoint, configured in code.</summary>
public sealed class RealtimeEndpointConfiguration
{
    /// <summary>Accept connections without a signed-in user. Default <c>false</c>: they get <c>401 Tars.Unauthorized</c>.</summary>
    public bool AllowAnonymous { get; set; }

    /// <summary>Runs when a connection opens, before any message reaches it: join it to its groups here.</summary>
    public Func<IRealtimeConnection, HttpContext, ValueTask>? OnConnect { get; set; }
}
