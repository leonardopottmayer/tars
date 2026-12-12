using AwesomeAssertions;
using Moq;
using Pottmayer.Tars.Core.Localization.Abstractions;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Tests.Unit;

public class DefaultHttpErrorMapperTests
{
    internal static DefaultHttpErrorMapper Create(string providerMessage = "localized")
    {
        var messages = new Mock<IMessageProvider>();
        messages.Setup(m => m.Get(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<object[]>()))
            .Returns(providerMessage);
        return new DefaultHttpErrorMapper(messages.Object);
    }

    [Fact]
    public void Map_builds_problem_details_from_the_error()
    {
        var problem = Create().Map(Error.NotFound("Users.NotFound", "User does not exist"));

        problem.Type.Should().Be("about:blank");
        problem.Title.Should().Be("Not Found");
        problem.Status.Should().Be(404);
        problem.Code.Should().Be("Users.NotFound");
        problem.Detail.Should().Be("User does not exist");
    }

    [Fact]
    public void Map_falls_back_to_message_provider_when_message_blank()
        => Create("fallback-msg").Map(new Error("Orders.Closed", "", ErrorType.Business)).Detail.Should().Be("fallback-msg");

    [Fact]
    public void Map_falls_back_to_the_tars_code_of_the_type_when_code_blank()
        => Create().Map(Error.Forbidden("", "no")).Code.Should().Be(TarsErrorCodes.Forbidden);

    [Fact]
    public void Map_validation_error_with_metadata_produces_errors_with_pointers()
    {
        var metadata = new Dictionary<string, object?> { ["Address.ZipCode"] = "invalid format" };
        var problem = Create().Map(Error.Validation("Users.Invalid", "bad", metadata));

        problem.Errors.Should().ContainSingle().Which.Should().Be(new HttpProblemError("#/address/zipCode", "invalid format"));
    }

    [Fact]
    public void Map_non_validation_error_has_no_errors()
        => Create().Map(Error.Business("Orders.Closed", "x")).Errors.Should().BeNull();

    [Fact]
    public void Map_exception_never_leaks_it()
    {
        var problem = Create("An unexpected error occurred.").Map(new InvalidOperationException("boom"));

        problem.Status.Should().Be(500);
        problem.Code.Should().Be(TarsErrorCodes.InternalServerError);
        problem.Detail.Should().NotContain("boom");
    }

    [Theory]
    [InlineData("email", "#/email")]
    [InlineData("Items[0].Name", "#/items/0/name")]
    [InlineData("$.items[1].unitPrice", "#/items/1/unitPrice")]
    [InlineData("a/b", "#/a~1b")]
    public void PointerFor_turns_field_paths_into_json_pointers(string field, string pointer)
        => HttpProblemError.PointerFor(field).Should().Be(pointer);
}
