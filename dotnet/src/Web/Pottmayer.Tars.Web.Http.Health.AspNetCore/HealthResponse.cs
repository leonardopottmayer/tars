using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace Pottmayer.Tars.Web.Http.Health.AspNetCore;

/// <summary>The default answer of the health endpoints (spec/health.md): <c>application/health+json</c>, from the IETF
/// draft <c>draft-inadarei-api-health-check-06</c>.</summary>
public static class HealthResponse
{
    /// <summary>The media type of the body.</summary>
    public const string ContentType = "application/health+json";

    /// <summary>The spec's name of a status: <c>pass</c>, <c>warn</c> or <c>fail</c>.</summary>
    public static string StatusName(HealthStatus status) => status switch
    {
        HealthStatus.Healthy => "pass",
        HealthStatus.Degraded => "warn",
        _ => "fail",
    };

    /// <summary>Writes the report as health+json: the status and each check's status and duration, never its error.</summary>
    public static Task WriteAsync(HttpContext context, HealthReport report)
    {
        context.Response.ContentType = ContentType;
        return context.Response.Body.WriteAsync(Body(report.Status, report.Entries.Select(e => (e.Key, e.Value.Status, e.Value.Duration.TotalMilliseconds)))).AsTask();
    }

    /// <summary>The body for these results, as UTF-8 bytes.</summary>
    public static byte[] Body(HealthStatus status, IEnumerable<(string Name, HealthStatus Status, double DurationMs)> results)
    {
        using var stream = new MemoryStream();
        using (var json = new Utf8JsonWriter(stream))
        {
            json.WriteStartObject();
            json.WriteString("status", StatusName(status));
            json.WriteStartObject("checks");
            foreach (var (name, checkStatus, durationMs) in results)
            {
                json.WriteStartArray(name);
                json.WriteStartObject();
                json.WriteString("status", StatusName(checkStatus));
                json.WriteNumber("observedValue", (long)Math.Round(durationMs, MidpointRounding.AwayFromZero));
                json.WriteString("observedUnit", "ms");
                json.WriteEndObject();
                json.WriteEndArray();
            }
            json.WriteEndObject();
            json.WriteEndObject();
        }
        return stream.ToArray();
    }
}
