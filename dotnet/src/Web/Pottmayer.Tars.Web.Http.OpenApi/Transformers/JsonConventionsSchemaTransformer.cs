using Microsoft.AspNetCore.OpenApi;
using Microsoft.OpenApi;

namespace Pottmayer.Tars.Web.Http.OpenApi.Transformers;

/// <summary>Rewrites the schemas of the types the spec's JSON conventions write as strings.</summary>
internal sealed class JsonConventionsSchemaTransformer : IOpenApiSchemaTransformer
{
    public Task TransformAsync(OpenApiSchema schema, OpenApiSchemaTransformerContext context, CancellationToken cancellationToken)
    {
        var declared = context.JsonTypeInfo.Type;
        var type = Nullable.GetUnderlyingType(declared) ?? declared;

        if (type == typeof(decimal))
            AsString(schema, declared != type, format: null, pattern: @"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$");
        else if (type == typeof(long))
            AsString(schema, declared != type, format: "int64", pattern: @"^-?(0|[1-9][0-9]*)$");
        else if (type == typeof(TimeSpan))
            AsString(schema, declared != type, format: "duration", pattern: null);

        return Task.CompletedTask;
    }

    private static void AsString(OpenApiSchema schema, bool nullable, string? format, string? pattern)
    {
        schema.Type = nullable ? JsonSchemaType.String | JsonSchemaType.Null : JsonSchemaType.String;
        schema.Format = format;
        schema.Pattern = pattern;
    }
}
