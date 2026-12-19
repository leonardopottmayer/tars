namespace Pottmayer.Tars.Security.Identity.Provider.Abstractions;

/// <summary>
/// A user as the provider sees one: their subject, whether they may sign in, and their claims, named as OpenID
/// Connect names them (<c>email</c>, <c>name</c>, <c>given_name</c>, …).
/// </summary>
public sealed record ProviderUser(string Subject, bool IsActive, IReadOnlyDictionary<string, object?> Claims);

/// <summary>What the application implements so the provider can read its users.</summary>
public interface IProviderUserService
{
    /// <summary>The user, or <c>null</c> when the subject is unknown.</summary>
    Task<ProviderUser?> FindAsync(string subject, CancellationToken cancellationToken = default);
}
