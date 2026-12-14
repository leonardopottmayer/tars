using System.Text.Json;
using AwesomeAssertions;
using Pottmayer.Tars.Security.DataProtection;
using Pottmayer.Tars.Security.DataProtection.Abstractions;
using Pottmayer.Tars.Security.DataProtection.Options;

namespace Pottmayer.Tars.Security.Tests.Unit.Conformance;

/// <summary>spec/conformance/protected-data.json.</summary>
public class ProtectedDataConformanceTests
{
    public static TheoryData<string> Unprotect => ConformanceVectors.Cases("protected-data.json", "unprotect");

    private static AesGcmSecretProtector Protector()
    {
        var options = new DataProtectionOptions { ActiveKeyVersion = "v1" };
        foreach (var key in ConformanceVectors.Load("protected-data.json").GetProperty("keys").EnumerateObject())
            options.Keys[key.Name] = key.Value.GetString()!;
        return new AesGcmSecretProtector(Microsoft.Extensions.Options.Options.Create(options));
    }

    [Theory]
    [MemberData(nameof(Unprotect))]
    public void Protected_values_open_as_the_spec_says(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var unprotect = () => Protector().Unprotect(c.GetProperty("protected").GetString()!, c.GetProperty("context").GetString()!);

        if (c.TryGetProperty("fails", out var fails) && fails.GetBoolean())
            unprotect.Should().Throw<SecretProtectionException>(json);
        else
            unprotect().Should().Be(c.GetProperty("plaintext").GetString(), json);
    }
}
