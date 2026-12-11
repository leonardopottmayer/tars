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
    /// <c>IHttpErrorMapper</c> produces, each with the <c>HttpErrorResponse</c> schema. Responses an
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
}
