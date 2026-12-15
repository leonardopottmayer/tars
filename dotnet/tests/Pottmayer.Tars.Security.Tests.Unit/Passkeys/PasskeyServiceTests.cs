using AwesomeAssertions;
using Pottmayer.Tars.Security.Passkeys;
using Pottmayer.Tars.Security.Passkeys.Abstractions;
using Pottmayer.Tars.Security.Passkeys.Options;
using Pottmayer.Tars.Security.Passkeys.Stores;
using Pottmayer.Tars.Security.Tests.Unit.Conformance;

namespace Pottmayer.Tars.Security.Tests.Unit.Passkeys;

/// <summary>The service's own rules, with an engine that accepts whatever it is told to.</summary>
public class PasskeyServiceTests
{
    private static readonly byte[] Ana = [1, 1, 1, 1];
    private static readonly byte[] Bia = [2, 2, 2, 2];
    private static readonly byte[] Key = [9, 9];

    private readonly ListPasskeyCredentialStore _credentials = new();
    private readonly StepClock _clock = new();
    private readonly FakeEngine _engine = new();
    private readonly PasskeyService _service;

    public PasskeyServiceTests()
    {
        var options = new FixedOptionsMonitor(new PasskeysOptions { RpId = "example.com", RpName = "Example", Origins = ["https://example.com"] });
        _service = new PasskeyService(_engine, _credentials, new InMemoryPasskeyCeremonyStore(_clock), options, _clock);
    }

    private static string Response(byte[] credentialId) => $$"""{"rawId":"{{Convert.ToBase64String(credentialId).TrimEnd('=').Replace('+', '-').Replace('/', '_')}}"}""";

    private async Task<StoredPasskey> RegisterAsync(byte[] user, byte[] credentialId)
    {
        _engine.Registration = new PasskeyRegistration(credentialId, Key, 0, ["internal"], null, true, true);
        var ceremony = await _service.BeginRegistrationAsync(new PasskeyUser(user, "ana", "Ana"), TestContext.Current.CancellationToken);
        return (await _service.FinishRegistrationAsync(ceremony.CeremonyId, "{}", "Phone", TestContext.Current.CancellationToken)).Value!;
    }

    [Fact]
    public async Task A_registration_stores_the_passkey_for_the_user_of_the_ceremony()
    {
        var passkey = await RegisterAsync(Ana, [7]);

        passkey.UserHandle.Should().Equal(Ana);
        passkey.Name.Should().Be("Phone");
        passkey.CreatedAt.Should().Be(_clock.Now);
        _credentials.Passkeys.Should().ContainSingle();
    }

    [Fact]
    public async Task A_registration_excludes_the_users_passkeys_only()
    {
        await RegisterAsync(Ana, [7]);
        await RegisterAsync(Bia, [8]);

        await _service.BeginRegistrationAsync(new PasskeyUser(Ana, "ana", "Ana"), TestContext.Current.CancellationToken);

        _engine.Excluded.Should().ContainSingle().Which.Should().Equal([7]);
    }

    [Fact]
    public async Task A_ceremony_is_single_use()
    {
        _engine.Registration = new PasskeyRegistration([7], Key, 0, [], null, false, false);
        var ceremony = await _service.BeginRegistrationAsync(new PasskeyUser(Ana, "ana", "Ana"), TestContext.Current.CancellationToken);
        await _service.FinishRegistrationAsync(ceremony.CeremonyId, "{}", "Phone", TestContext.Current.CancellationToken);

        var again = await _service.FinishRegistrationAsync(ceremony.CeremonyId, "{}", "Phone", TestContext.Current.CancellationToken);

        again.Errors.Single().Should().Be(PasskeyErrors.CeremonyNotFound);
    }

    [Fact]
    public async Task A_ceremony_expires()
    {
        var ceremony = await _service.BeginSignInAsync(TestContext.Current.CancellationToken);
        _clock.Now = _clock.Now.AddMinutes(5);

        (await _service.FinishSignInAsync(ceremony.CeremonyId, Response([7]), TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.CeremonyNotFound);
    }

    [Fact]
    public async Task A_ceremony_cannot_be_finished_as_the_other_kind()
    {
        var signIn = await _service.BeginSignInAsync(TestContext.Current.CancellationToken);
        var registration = await _service.BeginRegistrationAsync(new PasskeyUser(Ana, "ana", "Ana"), TestContext.Current.CancellationToken);

        (await _service.FinishRegistrationAsync(signIn.CeremonyId, "{}", "x", TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.CeremonyNotFound);
        (await _service.FinishSignInAsync(registration.CeremonyId, Response([7]), TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.CeremonyNotFound);
    }

    [Fact]
    public async Task A_credential_id_is_unique_across_users()
    {
        await RegisterAsync(Ana, [7]);
        _engine.Registration = new PasskeyRegistration([7], Key, 0, [], null, false, false);
        var ceremony = await _service.BeginRegistrationAsync(new PasskeyUser(Bia, "bia", "Bia"), TestContext.Current.CancellationToken);

        (await _service.FinishRegistrationAsync(ceremony.CeremonyId, "{}", "x", TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.CredentialExists);
    }

    [Fact]
    public async Task An_engine_refusal_is_a_verification_failure()
    {
        _engine.Refuse = true;
        var ceremony = await _service.BeginRegistrationAsync(new PasskeyUser(Ana, "ana", "Ana"), TestContext.Current.CancellationToken);

        (await _service.FinishRegistrationAsync(ceremony.CeremonyId, "{}", "x", TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.VerificationFailed);
        _credentials.Passkeys.Should().BeEmpty();
    }

    [Fact]
    public async Task A_sign_in_returns_the_owner_and_records_the_use()
    {
        await RegisterAsync(Ana, [7]);
        _engine.Assertion = new PasskeyAssertion([7], Ana, 0, BackedUp: false);
        var ceremony = await _service.BeginSignInAsync(TestContext.Current.CancellationToken);
        _clock.Now = _clock.Now.AddMinutes(1);

        var result = await _service.FinishSignInAsync(ceremony.CeremonyId, Response([7]), TestContext.Current.CancellationToken);

        result.Value!.UserHandle.Should().Equal(Ana);
        _credentials.Passkeys.Single().LastUsedAt.Should().Be(_clock.Now);
        _credentials.Passkeys.Single().BackedUp.Should().BeFalse();
    }

    [Theory]
    [InlineData(new byte[] { 2, 2, 2, 2 }, 0u)] // another user's handle
    [InlineData(new byte[] { 1, 1, 1, 1 }, 0u)] // counter 0 after 5
    public async Task A_sign_in_checks_the_owner_and_the_counter(byte[] handle, uint counter)
    {
        await RegisterAsync(Ana, [7]);
        _credentials.Passkeys[0] = _credentials.Passkeys[0] with { SignCount = handle[0] == 1 ? 5u : 0u };
        _engine.Assertion = new PasskeyAssertion([7], handle, counter, false);
        var ceremony = await _service.BeginSignInAsync(TestContext.Current.CancellationToken);

        (await _service.FinishSignInAsync(ceremony.CeremonyId, Response([7]), TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.VerificationFailed);
    }

    [Fact]
    public async Task A_sign_in_with_an_unknown_or_unreadable_credential_fails()
    {
        var unknown = await _service.BeginSignInAsync(TestContext.Current.CancellationToken);
        var garbage = await _service.BeginSignInAsync(TestContext.Current.CancellationToken);

        (await _service.FinishSignInAsync(unknown.CeremonyId, Response([7]), TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.UnknownCredential);
        (await _service.FinishSignInAsync(garbage.CeremonyId, "not json", TestContext.Current.CancellationToken)).Errors.Single().Should().Be(PasskeyErrors.VerificationFailed);
    }

    [Theory]
    [InlineData(0u, 0u, true)]
    [InlineData(0u, 1u, true)]
    [InlineData(5u, 6u, true)]
    [InlineData(5u, 5u, false)]
    [InlineData(5u, 0u, false)]
    public void The_counter_must_go_up_unless_both_are_zero(uint stored, uint received, bool ok)
        => PasskeyService.CounterMovedOn(stored, received).Should().Be(ok);

    [Theory]
    [InlineData("example.com", "Example", "https://example.com", true)]
    [InlineData("", "Example", "https://example.com", false)]
    [InlineData("example.com", "", "https://example.com", false)]
    [InlineData("example.com", "Example", "example.com", false)]
    [InlineData("example.com", "Example", null, false)]
    public void Options_are_validated(string rpId, string rpName, string? origin, bool valid)
        => PasskeysOptionsValidation.Validate(new PasskeysOptions { RpId = rpId, RpName = rpName, Origins = origin is null ? [] : [origin] }).Should().Be(valid);

    private sealed class FakeEngine : IPasskeyEngine
    {
        public PasskeyRegistration? Registration { get; set; }
        public PasskeyAssertion? Assertion { get; set; }
        public bool Refuse { get; set; }
        public IReadOnlyList<byte[]> Excluded { get; private set; } = [];

        public string CreateRegistrationOptions(PasskeyUser user, IReadOnlyList<byte[]> excludeCredentialIds)
        {
            Excluded = excludeCredentialIds;
            return "{\"kind\":\"create\"}";
        }

        public Task<PasskeyRegistration> VerifyRegistrationAsync(string optionsJson, string responseJson, CancellationToken cancellationToken = default)
            => Refuse ? throw new PasskeyVerificationException("no") : Task.FromResult(Registration!);

        public string CreateSignInOptions() => "{\"kind\":\"get\"}";

        public Task<PasskeyAssertion> VerifySignInAsync(string optionsJson, string responseJson, StoredPasskey credential, CancellationToken cancellationToken = default)
            => Refuse ? throw new PasskeyVerificationException("no") : Task.FromResult(Assertion!);
    }
}
