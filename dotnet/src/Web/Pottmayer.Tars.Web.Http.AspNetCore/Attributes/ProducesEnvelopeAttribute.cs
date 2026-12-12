using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;

namespace Pottmayer.Tars.Web.Http.AspNetCore.Attributes;

/// <summary>
/// Declares that the action answers with the success envelope <see cref="HttpResponse{T}"/> carrying
/// <typeparamref name="T"/> — what <c>ToActionResult()</c> and response wrapping produce. It is a
/// <see cref="ProducesResponseTypeAttribute"/>, so ApiExplorer and any OpenAPI generator read it as-is.
/// </summary>
/// <typeparam name="T">The type of the envelope's <c>data</c>.</typeparam>
/// <param name="statusCode">The success status code; 200 by default.</param>
[AttributeUsage(AttributeTargets.Method | AttributeTargets.Class, AllowMultiple = true, Inherited = true)]
public sealed class ProducesEnvelopeAttribute<T>(int statusCode = StatusCodes.Status200OK)
    : ProducesResponseTypeAttribute(typeof(HttpResponse<T>), statusCode);
