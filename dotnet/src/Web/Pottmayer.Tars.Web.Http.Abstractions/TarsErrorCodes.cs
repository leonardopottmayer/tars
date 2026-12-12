namespace Pottmayer.Tars.Web.Http.Abstractions;

/// <summary>The framework's own error codes, from spec/http-responses.md.</summary>
public static class TarsErrorCodes
{
    public const string InternalServerError = "Tars.InternalServerError";
    public const string Validation = "Tars.Validation";
    public const string Unauthorized = "Tars.Unauthorized";
    public const string Forbidden = "Tars.Forbidden";
    public const string NotFound = "Tars.NotFound";
    public const string Conflict = "Tars.Conflict";
    public const string Business = "Tars.Business";
    public const string RateLimited = "Tars.RateLimited";
    public const string HttpError = "Tars.HttpError";
}
