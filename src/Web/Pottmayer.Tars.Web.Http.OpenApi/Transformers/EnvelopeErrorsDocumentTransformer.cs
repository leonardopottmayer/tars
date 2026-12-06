using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.OpenApi;
using Pottmayer.Tars.Core.Primitives.Outcomes;
using Pottmayer.Tars.Web.Http.Abstractions;
using Pottmayer.Tars.Web.Http;

namespace Pottmayer.Tars.Web.Http.OpenApi.Transformers;

/// <summary>
/// Documents the error envelope: one <see cref="HttpErrorResponse"/> schema in the components, and on
/// every operation a response for each status code the error mapper can produce.
/// </summary>
internal sealed class EnvelopeErrorsDocumentTransformer(IHttpErrorMapper mapper) : IOpenApiDocumentTransformer
{
    internal const string SchemaId = nameof(HttpErrorResponse);
    private const string JsonContentType = "application/json";

    public async Task TransformAsync(OpenApiDocument document, OpenApiDocumentTransformerContext context, CancellationToken cancellationToken)
    {
        var codes = Enum.GetValues<ErrorType>().Select(mapper.MapToStatusCode).Distinct().Order().ToList();
        var schema = await context.GetOrCreateSchemaAsync(typeof(HttpErrorResponse), cancellationToken: cancellationToken);
        document.AddComponent(SchemaId, schema);
        var reference = new OpenApiSchemaReference(SchemaId, document);

        foreach (var path in document.Paths.Values)
        {
            if (path.Operations is null)
                continue;

            foreach (var operation in path.Operations.Values)
            {
                operation.Responses ??= [];
                foreach (var code in codes)
                {
                    var key = code.ToString();
                    if (operation.Responses.ContainsKey(key))
                        continue;

                    operation.Responses[key] = new OpenApiResponse
                    {
                        Description = ReasonPhrases.GetReasonPhrase(code),
                        Content = new Dictionary<string, OpenApiMediaType> { [JsonContentType] = new() { Schema = reference } },
                    };
                }
            }
        }
    }
}
