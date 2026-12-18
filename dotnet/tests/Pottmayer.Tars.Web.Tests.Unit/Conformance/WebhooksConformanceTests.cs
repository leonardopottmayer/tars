using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Pottmayer.Tars.Security.Signatures;
using Pottmayer.Tars.Security.Signatures.Abstractions;
using Pottmayer.Tars.Security.Signatures.BouncyCastle.DI;
using Pottmayer.Tars.Security.Signatures.DI;
using Pottmayer.Tars.Web.Http.Signatures;
using Pottmayer.Tars.Web.Http.Signatures.Abstractions;
using Pottmayer.Tars.Web.Http.Signatures.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Abstractions;
using Pottmayer.Tars.Web.Http.Webhooks.DI;
using Pottmayer.Tars.Web.Http.Webhooks.Delivery;
using Pottmayer.Tars.Web.Http.Webhooks.Options;

namespace Pottmayer.Tars.Web.Tests.Unit.Conformance;

/// <summary>spec/conformance/webhooks.json against the signers and verifiers, wired as an application wires them.</summary>
public class WebhooksConformanceTests
{
    private const string File = "webhooks.json";
    private static readonly JsonElement Vectors = ConformanceVectors.Load(File);
    private static readonly JsonElement Signatures = Vectors.GetProperty("httpSignatures");

    public static TheoryData<string> V1 => Cases("standardWebhooks", "v1");
    public static TheoryData<string> V2a => Cases("standardWebhooks", "v2a");
    public static TheoryData<string> StandardVerify => Cases("standardWebhooks", "verify", "cases");
    public static TheoryData<string> RfcExamples => Cases("httpSignatures", "rfcExamples");
    public static TheoryData<string> Components => Cases("httpSignatures", "components");
    public static TheoryData<string> Profile => Cases("httpSignatures", "profile");
    public static TheoryData<string> ProfileVerify => Cases("httpSignatures", "profileVerify", "cases");
    public static TheoryData<string> Digests => Cases("contentDigests");
    public static TheoryData<string> Outcomes => Cases("delivery", "outcomes");
    public static TheoryData<string> NextAttempts => Cases("delivery", "nextAttempt");

    [Fact]
    public void Delivers_with_the_spec_defaults()
    {
        var d = Vectors.GetProperty("delivery");
        var o = new WebhooksOptions();
        o.Timeout.Should().Be(TimeSpan.FromSeconds(d.GetProperty("timeoutSeconds").GetInt32()));
        o.EffectiveSchedule.Should().HaveCount(d.GetProperty("maxAttempts").GetInt32());
        o.EffectiveSchedule.Select(t => (long)t.TotalSeconds).Should().Equal(d.GetProperty("scheduleSeconds").EnumerateArray().Select(e => e.GetInt64()));
    }

    [Theory, MemberData(nameof(Outcomes))]
    public void Classifies_answers(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        int? status = c.GetProperty("status").ValueKind == JsonValueKind.Null ? null : c.GetProperty("status").GetInt32();
        var expected = c.GetProperty("outcome").GetString() switch
        {
            "delivered" => WebhookOutcome.Delivered,
            "disable" => WebhookOutcome.Disable,
            _ => WebhookOutcome.Retry,
        };
        Policy().Classify(status).Should().Be(expected);
    }

    [Theory, MemberData(nameof(NextAttempts))]
    public void Schedules_the_next_attempt(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var failedAt = c.TryGetProperty("failedAt", out var at) ? DateTimeOffset.FromUnixTimeSeconds(at.GetInt64()) : DateTimeOffset.UnixEpoch;
        var delay = Policy().NextDelay(
            c.GetProperty("failedAttempt").GetInt32(),
            c.TryGetProperty("retryAfter", out var ra) ? ra.GetString() : null,
            failedAt);
        var expected = c.GetProperty("delaySeconds");
        if (expected.ValueKind == JsonValueKind.Null)
            delay.Should().BeNull();
        else
            delay.Should().Be(TimeSpan.FromSeconds(expected.GetInt64()));
    }

    private static StandardWebhookRetryPolicy Policy() => new(Microsoft.Extensions.Options.Options.Create(new WebhooksOptions()));

    [Theory, MemberData(nameof(V1))]
    public void Signs_standard_webhooks_v1(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var headers = Services(DateTimeOffset.UnixEpoch).GetRequiredService<IStandardWebhookSigner>()
            .Sign(Outgoing(c), new StandardWebhookKeys([c.GetProperty("secret").GetString()!]));
        Header(headers, WebhookHeaders.Signature).Should().Be(c.GetProperty("signature").GetString(), c.GetProperty("reason").GetString());
        Header(headers, WebhookHeaders.Id).Should().Be(c.GetProperty("id").GetString());
        Header(headers, WebhookHeaders.Timestamp).Should().Be(c.GetProperty("timestamp").GetInt64().ToString());
    }

    [Theory, MemberData(nameof(V2a))]
    public void Signs_standard_webhooks_v2a(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var headers = Services(DateTimeOffset.UnixEpoch).GetRequiredService<IStandardWebhookSigner>()
            .Sign(Outgoing(c), new StandardWebhookKeys([c.GetProperty("privateKey").GetString()!], c.GetProperty("endpointId").GetString()));
        Header(headers, WebhookHeaders.Signature).Should().Be(c.GetProperty("signature").GetString(), c.GetProperty("reason").GetString());
    }

    [Theory, MemberData(nameof(StandardVerify))]
    public void Verifies_standard_webhooks(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var v = Vectors.GetProperty("standardWebhooks").GetProperty("verify");
        var trusted = new StandardWebhookKeys(
            [.. Strings(v.GetProperty("secrets")), .. Strings(v.GetProperty("publicKeys"))],
            v.GetProperty("endpointId").GetString());
        var incoming = new IncomingWebhook("POST", "https://hooks.example.com/",
            [.. c.GetProperty("headers").EnumerateObject().Select(h => new KeyValuePair<string, string>(h.Name, h.Value.GetString()!))],
            Encoding.UTF8.GetBytes(c.GetProperty("body").GetString()!));

        var result = Services(Now(v)).GetRequiredService<IStandardWebhookVerifier>().Verify(incoming, trusted);

        ExpectOutcome(c, result.IsSuccess, result.IsSuccess ? null : result.Errors[0].Code);
    }

    [Theory, MemberData(nameof(RfcExamples))]
    public void Reproduces_the_RFC_9421_examples(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var label = c.GetProperty("label").GetString()!;
        var message = Message(Signatures.GetProperty("messages").GetProperty(c.GetProperty("message").GetString()!));
        var key = Key(c.GetProperty("keyid").GetString()!);
        var input = ParseInput(label, c.GetProperty("signatureInput").GetString()!);

        HttpSignatureBase.Build(message, input).Should().Be(c.GetProperty("signatureBase").GetString());

        var services = Services(DateTimeOffset.UnixEpoch);
        var algorithm = services.GetRequiredService<SignatureAlgorithmCatalog>().Get(key.Algorithm);
        var signature = SignatureBytes(label, c.GetProperty("signature").GetString()!);
        algorithm.Verify(Encoding.ASCII.GetBytes(c.GetProperty("signatureBase").GetString()!), signature, key).Should().BeTrue();
        if (c.GetProperty("deterministic").GetBoolean())
            services.GetRequiredService<IHttpMessageSigner>().Sign(message, input, key).Signature.Should().Be(c.GetProperty("signature").GetString());
    }

    [Theory, MemberData(nameof(Components))]
    public void Reads_component_values(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var message = Message(c.GetProperty("message"));
        var component = c.GetProperty("component").GetString()!;
        if (c.TryGetProperty("fails", out _))
            FluentActions.Invoking(() => HttpSignatureBase.ComponentValue(message, component)).Should().Throw<HttpSignatureException>();
        else
            HttpSignatureBase.ComponentValue(message, component).Should().Be(c.GetProperty("value").GetString());
    }

    [Theory, MemberData(nameof(Profile))]
    public void Signs_with_the_webhook_profile(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var webhook = new OutgoingWebhook(c.GetProperty("webhookId").GetString()!,
            DateTimeOffset.FromUnixTimeSeconds(c.GetProperty("created").GetInt64()), c.GetProperty("url").GetString()!,
            Encoding.UTF8.GetBytes(c.GetProperty("body").GetString()!));

        var headers = Services(DateTimeOffset.UnixEpoch).GetRequiredService<IHttpSignatureWebhookSigner>()
            .Sign(webhook, Key(c.GetProperty("keyid").GetString()!));

        foreach (var expected in c.GetProperty("headers").EnumerateObject().Where(h => h.Name != "content-type"))
            Header(headers, expected.Name).Should().Be(expected.Value.GetString(), expected.Name);
    }

    [Theory, MemberData(nameof(ProfileVerify))]
    public async Task Verifies_with_the_webhook_profile(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var r = c.GetProperty("request");
        var incoming = new IncomingWebhook(r.GetProperty("method").GetString()!, r.GetProperty("url").GetString()!,
            [.. r.GetProperty("headers").EnumerateObject().Select(h => new KeyValuePair<string, string>(h.Name, h.Value.GetString()!))],
            Encoding.UTF8.GetBytes(r.GetProperty("body").GetString()!));

        var result = await Services(Now(Signatures.GetProperty("profileVerify"))).GetRequiredService<IHttpSignatureWebhookVerifier>()
            .VerifyAsync(incoming, cancellationToken: TestContext.Current.CancellationToken);

        ExpectOutcome(c, result.IsSuccess, result.IsSuccess ? null : result.Errors[0].Code);
    }

    [Theory, MemberData(nameof(Digests))]
    public void Computes_and_checks_content_digests(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var body = Encoding.UTF8.GetBytes(c.GetProperty("body").GetString()!);
        ContentDigest.Compute(c.GetProperty("algorithm").GetString()!, body).Should().Be(c.GetProperty("value").GetString());
        ContentDigest.Matches(c.GetProperty("value").GetString()!, body).Should().BeTrue();
        ContentDigest.Matches(c.GetProperty("value").GetString()!, [.. body, (byte)' ']).Should().BeFalse();
    }

    private static ServiceProvider Services(DateTimeOffset now)
    {
        var services = new ServiceCollection();
        services.AddSingleton<TimeProvider>(new FixedClock(now));
        services.AddOptions<WebhooksOptions>();
        services.AddTarsSignatureAlgorithmCatalog();
        services.AddTarsSignatureHmacSha256();
        services.AddTarsSignatureEcdsaP256Sha256();
        services.AddTarsSignatureRsaPssSha512();
        services.AddTarsSignatureEd25519BouncyCastle();
        services.AddTarsSignatureKeys(Signatures.GetProperty("keys").EnumerateObject().Select(k => Key(k.Name)));
        services.AddTarsStandardWebhookSigner();
        services.AddTarsStandardWebhookVerifier();
        services.AddTarsHttpMessageSigner();
        services.AddTarsHttpMessageVerifier();
        services.AddTarsHttpSignatureWebhookProfile();
        services.AddTarsHttpSignatureWebhookSigner();
        services.AddTarsHttpSignatureWebhookVerifier();
        return services.BuildServiceProvider();
    }

    private static SignatureKey Key(string id)
    {
        var k = Signatures.GetProperty("keys").GetProperty(id);
        return new SignatureKey(id, k.GetProperty("alg").GetString()!)
        {
            Secret = k.TryGetProperty("secret", out var s) ? Convert.FromBase64String(s.GetString()!) : null,
            PrivateKeyPem = k.TryGetProperty("privateKey", out var priv) ? priv.GetString() : null,
            PublicKeyPem = k.TryGetProperty("publicKey", out var pub) ? pub.GetString() : null,
        };
    }

    private static HttpSignatureMessage Message(JsonElement m) => new()
    {
        Method = m.TryGetProperty("method", out var method) ? method.GetString() : null,
        TargetUri = m.TryGetProperty("url", out var url) ? url.GetString() : null,
        Status = m.TryGetProperty("status", out var status) ? status.GetInt32() : null,
        Headers = [.. m.GetProperty("headers").EnumerateArray().Select(h => new KeyValuePair<string, string>(h[0].GetString()!, h[1].GetString()!))],
    };

    /// <summary>A plain read of the vector's signature-input, enough for the RFC's examples (strings and integers only).</summary>
    private static HttpSignatureInput ParseInput(string label, string signatureInput)
    {
        var value = signatureInput[(label.Length + 1)..];
        var close = value.IndexOf(')');
        var components = value[1..close].Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList();
        var parameters = value[(close + 1)..].Split(';', StringSplitOptions.RemoveEmptyEntries).Select(p =>
        {
            var (name, raw) = (p[..p.IndexOf('=')], p[(p.IndexOf('=') + 1)..]);
            return new KeyValuePair<string, object>(name, raw.StartsWith('"') ? raw.Trim('"') : long.Parse(raw));
        }).ToList();
        return new HttpSignatureInput(label, components, parameters);
    }

    private static byte[] SignatureBytes(string label, string signature) => Convert.FromBase64String(signature[(label.Length + 2)..^1]);

    private static OutgoingWebhook Outgoing(JsonElement c)
        => new(c.GetProperty("id").GetString()!, DateTimeOffset.FromUnixTimeSeconds(c.GetProperty("timestamp").GetInt64()),
            "https://hooks.example.com/", Encoding.UTF8.GetBytes(c.GetProperty("body").GetString()!));

    private static void ExpectOutcome(JsonElement c, bool success, string? code)
    {
        var reason = c.GetProperty("reason").GetString();
        if (c.TryGetProperty("fails", out var fails))
            code.Should().Be(fails.GetString(), reason);
        else
            success.Should().BeTrue(reason);
    }

    private static string? Header(IEnumerable<KeyValuePair<string, string>> headers, string name)
        => headers.FirstOrDefault(h => string.Equals(h.Key, name, StringComparison.OrdinalIgnoreCase)).Value;

    private static IEnumerable<string> Strings(JsonElement array) => array.EnumerateArray().Select(e => e.GetString()!);

    private static DateTimeOffset Now(JsonElement e) => DateTimeOffset.FromUnixTimeSeconds(e.GetProperty("now").GetInt64());

    private static TheoryData<string> Cases(params string[] path)
    {
        var node = Vectors;
        foreach (var segment in path)
            node = node.GetProperty(segment);
        var data = new TheoryData<string>();
        foreach (var item in node.EnumerateArray())
            data.Add(item.GetRawText());
        return data;
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
