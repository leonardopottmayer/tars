namespace Pottmayer.Tars.Web.Http.Webhooks.EntityFrameworkCore;

/// <summary>Table and column names, shared by the EF mapping and the shipped SQL so they never drift.</summary>
public static class WebhookStorage
{
    public const string EndpointTable = "tars_webhook_endpoint";
    public const string MessageTable = "tars_webhook_message";

    public const string IdColumn = "id";
    public const string OwnerColumn = "owner";
    public const string UrlColumn = "url";
    public const string SchemeColumn = "scheme";
    public const string EventTypesColumn = "event_types";
    public const string ProtectedSecretColumn = "protected_secret";
    public const string KeyIdColumn = "key_id";
    public const string AlgorithmColumn = "algorithm";
    public const string CreatedAtColumn = "created_at";
    public const string DisabledAtColumn = "disabled_at";
    public const string FailingSinceColumn = "failing_since";

    public const string EndpointIdColumn = "endpoint_id";
    public const string WebhookIdColumn = "webhook_id";
    public const string EventTypeColumn = "event_type";
    public const string BodyColumn = "body";
    public const string StatusColumn = "status";
    public const string AttemptsColumn = "attempts";
    public const string NextAttemptAtColumn = "next_attempt_at";
    public const string DeliveredAtColumn = "delivered_at";
    public const string LastStatusCodeColumn = "last_status_code";
    public const string LastErrorColumn = "last_error";
}
