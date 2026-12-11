using Microsoft.AspNetCore.OpenApi;
using Pottmayer.Tars.Web.Http.OpenApi.Transformers;

namespace Pottmayer.Tars.Web.Http.OpenApi.DI;

/// <summary>
/// OpenAPI registrations that describe the Tars HTTP envelopes in a document built by
/// <c>Microsoft.AspNetCore.OpenApi</c>.
/// </summary>
public static class WebHttpOpenApiOptionsDI
{
    /// <summary>
    /// Adds, to every operation of the document, one error response per status code the registered
    /// <c>IHttpErrorMapper</c> produces, each with the <c>HttpProblem</c> schema as <c>application/problem+json</c>. Responses an
    /// operation already declares for a code are kept. Needs an <c>IHttpErrorMapper</c> in the
    /// container (for example <c>AddTarsDefaultHttpErrorMapper()</c>).
    /// </summary>
    /// <param name="options">The OpenAPI document options.</param>
    /// <returns>The same options.</returns>
    public static OpenApiOptions AddTarsEnvelopeErrors(this OpenApiOptions options)
    {
        options.AddDocumentTransformer<EnvelopeErrorsDocumentTransformer>();
        return options;
    }

    /// <summary>
    /// Describes the spec's JSON conventions in the schemas: decimals and <see cref="long"/> as strings
    /// with their pattern, and <see cref="TimeSpan"/> as an ISO 8601 duration. Pair it with
    /// <c>AddTarsJsonConventions()</c>.
    /// </summary>
    /// <param name="options">The OpenAPI document options.</param>
    /// <returns>The same options.</returns>
    public static OpenApiOptions AddTarsJsonSchemas(this OpenApiOptions options)
    {
        options.AddSchemaTransformer<JsonConventionsSchemaTransformer>();
        return options;
    }
}
