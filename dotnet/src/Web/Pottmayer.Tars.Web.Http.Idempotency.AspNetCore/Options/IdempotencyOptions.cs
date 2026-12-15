namespace Pottmayer.Tars.Web.Http.Idempotency.AspNetCore.Options;

/// <summary>How long Idempotency-Key claims and kept responses live.</summary>
public sealed class IdempotencyOptions
{
    /// <summary>Default configuration section these options bind from.</summary>
    public const string SectionName = "Tars:Web:Http:Idempotency";

    /// <summary>Message reported when validation fails at startup.</summary>
    public const string ValidationErrorMessage = "Invalid IdempotencyOptions: Retention and ClaimTimeout must be positive.";

    /// <summary>How long a kept response is replayed. Default 24 hours.</summary>
    public TimeSpan Retention { get; set; } = TimeSpan.FromHours(24);

    /// <summary>How long a claim holds the key while the first request runs; it expires on its own after, so a process
    /// that dies mid-request does not hold the key forever. Default 1 minute.</summary>
    public TimeSpan ClaimTimeout { get; set; } = TimeSpan.FromMinutes(1);

    /// <summary>Whether both windows are positive.</summary>
    public bool IsValid() => Retention > TimeSpan.Zero && ClaimTimeout > TimeSpan.Zero;
}
