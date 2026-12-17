using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Security.Passkeys;
using Pottmayer.Tars.Security.Passkeys.Abstractions;
using Pottmayer.Tars.Security.Passkeys.Options;
using Pottmayer.Tars.Security.Passkeys.Fido2;
using Pottmayer.Tars.Security.Passkeys.Stores;
using Pottmayer.Tars.Security.Tests.Unit.Passkeys;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>spec/conformance/passkeys.json, through the service and the Fido2NetLib engine.</summary>
public class PasskeysConformanceTests
{
    private const string File = "passkeys.json";

    public static TheoryData<string> Registrations => ConformanceVectors.Cases(File, "registration");
    public static TheoryData<string> SignIns => ConformanceVectors.Cases(File, "signIn");

    private readonly ListPasskeyCredentialStore _credentials = new();
    private readonly StepClock _clock = new();
    private readonly InMemoryPasskeyCeremonyStore _ceremonies;
    private readonly PasskeyService _service;

    public PasskeysConformanceTests()
    {
        var root = ConformanceVectors.Load(File);
        var options = new PasskeysOptions
        {
            RpId = root.GetProperty("rpId").GetString()!,
            RpName = "Example",
            Origins = root.GetProperty("origins").EnumerateArray().Select(o => o.GetString()!).ToList(),
        };
        var monitor = new FixedOptionsMonitor(options);
        _ceremonies = new InMemoryPasskeyCeremonyStore(_clock);
        _service = new PasskeyService(new Fido2PasskeyEngine(monitor), _credentials, _ceremonies, monitor, _clock);
    }

    [Theory]
    [MemberData(nameof(Registrations))]
    public async Task Registrations_are_verified_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var handle = Bytes(c.GetProperty("options").GetProperty("user").GetProperty("id"));
        await _ceremonies.StoreAsync("c", new PasskeyChallenge(PasskeyCeremonyKind.Registration, c.GetProperty("options").GetRawText(), handle), _clock.Now.AddMinutes(5), TestContext.Current.CancellationToken);

        var result = await _service.FinishRegistrationAsync("c", c.GetProperty("response").GetRawText(), "Phone", TestContext.Current.CancellationToken);

        if (c.TryGetProperty("error", out var error))
        {
            result.IsFailure.Should().BeTrue(json);
            result.Errors[0].Code.Should().Be(error.GetString());
            return;
        }

        result.IsSuccess.Should().BeTrue(string.Join(", ", result.Errors.Select(e => e.Code)));
        var e = c.GetProperty("expected");
        var p = result.Value!;
        p.CredentialId.Should().Equal(Bytes(e.GetProperty("credentialId")));
        p.UserHandle.Should().Equal(Bytes(e.GetProperty("userHandle")));
        p.PublicKey.Should().Equal(Bytes(e.GetProperty("publicKey")));
        p.SignCount.Should().Be(e.GetProperty("signCount").GetUInt32());
        p.Aaguid.Should().Be(Guid.Parse(e.GetProperty("aaguid").GetString()!));
        p.BackupEligible.Should().Be(e.GetProperty("backupEligible").GetBoolean());
        p.BackedUp.Should().Be(e.GetProperty("backedUp").GetBoolean());
        p.Transports.Should().Equal(e.GetProperty("transports").EnumerateArray().Select(t => t.GetString()));
    }

    [Theory]
    [MemberData(nameof(SignIns))]
    public async Task Sign_ins_are_verified_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        if (c.TryGetProperty("credential", out var cred))
            _credentials.Passkeys.Add(new StoredPasskey(
                Bytes(cred.GetProperty("id")), Bytes(cred.GetProperty("userHandle")), Bytes(cred.GetProperty("publicKey")),
                cred.GetProperty("signCount").GetUInt32(), [], null, true, true, "Phone", _clock.Now, null));
        await _ceremonies.StoreAsync("c", new PasskeyChallenge(PasskeyCeremonyKind.SignIn, c.GetProperty("options").GetRawText(), null), _clock.Now.AddMinutes(5), TestContext.Current.CancellationToken);

        var result = await _service.FinishSignInAsync("c", c.GetProperty("response").GetRawText(), TestContext.Current.CancellationToken);

        if (c.TryGetProperty("error", out var error))
        {
            result.IsFailure.Should().BeTrue(json);
            result.Errors[0].Code.Should().Be(error.GetString());
            return;
        }

        result.IsSuccess.Should().BeTrue(string.Join(", ", result.Errors.Select(e => e.Code)));
        var e = c.GetProperty("expected");
        result.Value!.UserHandle.Should().Equal(Bytes(e.GetProperty("userHandle")));
        result.Value.CredentialId.Should().Equal(Bytes(e.GetProperty("credentialId")));
        _credentials.Passkeys.Single().SignCount.Should().Be(e.GetProperty("signCount").GetUInt32());
    }

    private static byte[] Bytes(JsonElement base64Url)
    {
        var s = base64Url.GetString()!.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(s.PadRight(s.Length + (4 - s.Length % 4) % 4, '='));
    }
}

internal sealed class FixedOptionsMonitor(PasskeysOptions value) : Microsoft.Extensions.Options.IOptionsMonitor<PasskeysOptions>
{
    public PasskeysOptions CurrentValue => value;
    public PasskeysOptions Get(string? name) => value;
    public IDisposable? OnChange(Action<PasskeysOptions, string?> listener) => null;
}
