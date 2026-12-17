using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Tests.Unit.Totp;
using Pottmayer.Tars.Security.Totp;
using Pottmayer.Tars.Security.Totp.Abstractions;
using Pottmayer.Tars.Security.Totp.OtpNet;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>spec/conformance/totp.json against the Otp.NET engine, the rules and the service.</summary>
public class TotpConformanceTests
{
    private const string File = "totp.json";
    private static readonly JsonElement Vectors = ConformanceVectors.Load(File);
    private static readonly string Secret = Vectors.GetProperty("secret").GetString()!;

    public static TheoryData<string> Codes => ConformanceVectors.Cases(File, "codes");
    public static TheoryData<string> Uris => ConformanceVectors.Cases(File, "uris");
    public static TheoryData<string> Verify => ConformanceVectors.Cases(File, "verify");
    public static TheoryData<string> RecoveryCodes => ConformanceVectors.Cases(File, "recoveryCodes");

    [Theory, MemberData(nameof(Codes))]
    public void The_engine_computes_the_RFC_6238_codes(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        TotpRules.StepAt(DateTimeOffset.FromUnixTimeSeconds(c.GetProperty("unix").GetInt64())).Should().Be(c.GetProperty("step").GetInt64());
        new OtpNetTotpEngine().ComputeCode(Secret, c.GetProperty("step").GetInt64()).Should().Be(c.GetProperty("code").GetString());
    }

    [Theory, MemberData(nameof(Uris))]
    public void Builds_the_enrollment_uri(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        TotpRules.EnrollmentUri(Secret, c.GetProperty("issuer").GetString()!, c.GetProperty("account").GetString()!)
            .Should().Be(c.GetProperty("uri").GetString());
    }

    [Theory, MemberData(nameof(Verify))]
    public async Task Verifies_with_drift_and_without_replay(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var (service, store, _) = Totps.Create(DateTimeOffset.FromUnixTimeSeconds(Vectors.GetProperty("now").GetInt64()));
        long? last = c.GetProperty("lastUsedStep").ValueKind == JsonValueKind.Null ? null : c.GetProperty("lastUsedStep").GetInt64();
        await store.SaveAsync(new TotpCredential("u1", new ContextProtector().Protect(Secret, TotpRules.ProtectionContext("u1")), DateTimeOffset.UnixEpoch, last));

        var result = await service.VerifyAsync("u1", c.GetProperty("code").GetString()!);

        if (c.TryGetProperty("fails", out _))
            result.IsSuccess.Should().BeFalse(c.GetProperty("reason").GetString());
        else
        {
            result.IsSuccess.Should().BeTrue(c.GetProperty("reason").GetString());
            store.Credentials["u1"].LastUsedStep.Should().Be(c.GetProperty("step").GetInt64());
        }
    }

    [Theory, MemberData(nameof(RecoveryCodes))]
    public void Hashes_recovery_codes(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        TotpRules.HashRecoveryCode(c.GetProperty("input").GetString()!).Should().Be(c.GetProperty("hash").GetString());
    }
}
