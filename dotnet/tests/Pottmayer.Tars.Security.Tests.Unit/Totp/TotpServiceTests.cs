using AwesomeAssertions;
using Pottmayer.Tars.Security.Totp;
using Pottmayer.Tars.Security.Totp.Abstractions;
using Pottmayer.Tars.Security.Totp.OtpNet;

namespace Pottmayer.Tars.Security.Tests.Unit.Totp;

public class TotpServiceTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
    private static readonly OtpNetTotpEngine Engine = new();

    private static string CodeAt(string secret, DateTimeOffset at) => Engine.ComputeCode(secret, TotpRules.StepAt(at));

    [Fact]
    public async Task Enrolls_verifies_and_refuses_a_replay()
    {
        var (service, store, time) = Totps.Create(Now);

        var enrollment = (await service.BeginEnrollmentAsync("u1", "ana@example.com")).Value!;
        enrollment.Secret.Should().MatchRegex("^[A-Z2-7]{32}$");
        enrollment.Uri.Should().StartWith("otpauth://totp/Tars:ana%40example.com?secret=" + enrollment.Secret);
        store.Credentials["u1"].ProtectedSecret.Should().Be($"tars.totp.u1|{enrollment.Secret}");
        (await service.IsEnabledAsync("u1")).Should().BeFalse();

        var codes = (await service.ConfirmEnrollmentAsync("u1", CodeAt(enrollment.Secret, Now))).Value!;
        codes.Should().HaveCount(10).And.OnlyContain(c => System.Text.RegularExpressions.Regex.IsMatch(c, "^[A-Z2-7]{5}-[A-Z2-7]{5}$"));
        (await service.IsEnabledAsync("u1")).Should().BeTrue();

        // The code that confirmed the enrollment can't sign in: its step is used.
        (await service.VerifyAsync("u1", CodeAt(enrollment.Secret, Now))).Errors[0].Code.Should().Be("Tars.Totp.InvalidCode");
        time.Now = Now.AddSeconds(30);
        (await service.VerifyAsync("u1", CodeAt(enrollment.Secret, time.Now))).Value!.Method.Should().Be(TotpMethod.Totp);
        (await service.BeginEnrollmentAsync("u1", "ana@example.com")).Errors[0].Code.Should().Be("Tars.Totp.AlreadyEnabled");
    }

    [Fact]
    public async Task A_recovery_code_works_once_and_regenerating_drops_the_old_ones()
    {
        var (service, _, _) = Totps.Create(Now);
        var secret = (await service.BeginEnrollmentAsync("u1", "ana")).Value!.Secret;
        var codes = (await service.ConfirmEnrollmentAsync("u1", CodeAt(secret, Now))).Value!;

        (await service.VerifyAsync("u1", codes[0].ToLowerInvariant())).Value!.Method.Should().Be(TotpMethod.RecoveryCode);
        (await service.VerifyAsync("u1", codes[0])).IsSuccess.Should().BeFalse();

        var fresh = (await service.RegenerateRecoveryCodesAsync("u1")).Value!;
        (await service.VerifyAsync("u1", codes[1])).IsSuccess.Should().BeFalse();
        (await service.VerifyAsync("u1", fresh[1])).IsSuccess.Should().BeTrue();
    }

    [Fact]
    public async Task Without_an_enabled_totp_nothing_verifies()
    {
        var (service, _, _) = Totps.Create(Now);
        (await service.VerifyAsync("u1", "123456")).Errors[0].Code.Should().Be("Tars.Totp.NotEnabled");
        (await service.ConfirmEnrollmentAsync("u1", "123456")).Errors[0].Code.Should().Be("Tars.Totp.NotEnabled");

        var secret = (await service.BeginEnrollmentAsync("u1", "ana")).Value!.Secret;
        (await service.VerifyAsync("u1", CodeAt(secret, Now))).Errors[0].Code.Should().Be("Tars.Totp.NotEnabled"); // still pending
        (await service.ConfirmEnrollmentAsync("u1", "000000" == CodeAt(secret, Now) ? "111111" : "000000")).Errors[0].Code.Should().Be("Tars.Totp.InvalidCode");

        await service.ConfirmEnrollmentAsync("u1", CodeAt(secret, Now));
        await service.DisableAsync("u1");
        (await service.IsEnabledAsync("u1")).Should().BeFalse();
        (await service.RegenerateRecoveryCodesAsync("u1")).Errors[0].Code.Should().Be("Tars.Totp.NotEnabled");
    }
}
