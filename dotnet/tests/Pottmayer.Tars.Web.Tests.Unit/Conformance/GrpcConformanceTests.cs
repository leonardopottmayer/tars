using System.Text.Json;
using AwesomeAssertions;
using Grpc.Core;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Grpc;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Tests.Unit.Conformance;

/// <summary>spec/conformance/grpc.json against the <see cref="GrpcErrorMapper"/>.</summary>
public class GrpcConformanceTests
{
    private static readonly GrpcErrorMapper Mapper = new();

    [Theory]
    [MemberData(nameof(ToStatus))]
    public void A_problem_becomes_a_status_with_the_same_bytes_everywhere(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var problem = c.GetProperty("problem").Deserialize<HttpProblem>()!;

        var exception = Mapper.ToRpcException(problem);

        ((int)exception.StatusCode).Should().Be(c.GetProperty("grpcCode").GetInt32());
        exception.Status.Detail.Should().Be(c.GetProperty("message").GetString());
        Convert.ToBase64String(exception.Trailers.GetValueBytes("grpc-status-details-bin")!).Should().Be(c.GetProperty("details").GetString());
    }

    [Theory]
    [MemberData(nameof(FromStatus))]
    public void A_status_is_read_back_as_the_tars_error(string json)
    {
        var c = JsonDocument.Parse(json).RootElement;
        var trailers = new Metadata();
        if (c.GetProperty("details").GetString() is { } details)
            trailers.Add("grpc-status-details-bin", Convert.FromBase64String(details));
        var status = new Status((StatusCode)c.GetProperty("grpcCode").GetInt32(), c.GetProperty("message").GetString()!);

        var read = Mapper.FromRpcException(new RpcException(status, trailers));

        var expected = c.GetProperty("error");
        read.Error.Code.Should().Be(expected.GetProperty("code").GetString());
        TypeName(read.Error.Type).Should().Be(expected.GetProperty("type").GetString());
        read.Error.Message.Should().Be(expected.GetProperty("detail").GetString());
        if (expected.TryGetProperty("errors", out var errors))
            read.FieldErrors.Should().BeEquivalentTo(errors.Deserialize<List<HttpProblemError>>(), o => o.WithStrictOrdering());
        else
            read.FieldErrors.Should().BeNull();
    }

    public static TheoryData<string> ToStatus() => ConformanceVectors.Cases("grpc.json", "toStatus");
    public static TheoryData<string> FromStatus() => ConformanceVectors.Cases("grpc.json", "fromStatus");

    private static string TypeName(ErrorType type) => type switch
    {
        ErrorType.Validation => "validation",
        ErrorType.Unauthorized => "unauthorized",
        ErrorType.Forbidden => "forbidden",
        ErrorType.NotFound => "not-found",
        ErrorType.Conflict => "conflict",
        ErrorType.Business => "business",
        _ => "unexpected",
    };
}
