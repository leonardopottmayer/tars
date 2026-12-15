namespace Pottmayer.Tars.Web.Http.Idempotency.AspNetCore;

/// <summary>The error codes of Idempotency-Key (spec/headers.md, "Idempotency").</summary>
public static class IdempotencyErrors
{
    /// <summary>The endpoint requires an Idempotency-Key and the request sent none (400).</summary>
    public const string KeyMissing = "Tars.IdempotencyKeyMissing";

    /// <summary>The key is empty or longer than 255 characters (400).</summary>
    public const string KeyInvalid = "Tars.IdempotencyKeyInvalid";

    /// <summary>The key was used for another request: another endpoint or another body (422).</summary>
    public const string KeyReused = "Tars.IdempotencyKeyReused";

    /// <summary>The first request with this key is still running (409).</summary>
    public const string InProgress = "Tars.IdempotencyInProgress";
}
