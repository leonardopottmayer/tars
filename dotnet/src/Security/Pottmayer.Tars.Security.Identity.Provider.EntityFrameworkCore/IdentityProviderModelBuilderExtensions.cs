using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Pottmayer.Tars.Security.Identity.Provider.Abstractions;

namespace Pottmayer.Tars.Security.Identity.Provider.EntityFrameworkCore;

/// <summary>Adds the identity provider's tables (clients, consents, artifacts) to a DbContext.</summary>
public static class IdentityProviderModelBuilderExtensions
{
    // Scopes, grant types and redirect URIs never contain a space: one space-separated column each.
    private static readonly ValueComparer<IReadOnlyList<string>> ListComparer = new(
        (a, b) => a!.SequenceEqual(b!),
        v => v.Aggregate(0, (h, s) => HashCode.Combine(h, s.GetHashCode(StringComparison.Ordinal))),
        v => v.ToList());

    /// <summary>Maps <see cref="ProviderClient"/>, <see cref="ProviderConsent"/> and <see cref="ProviderArtifact"/>. Call it from <c>OnModelCreating</c>.</summary>
    public static ModelBuilder AddTarsIdentityProvider(this ModelBuilder modelBuilder, string? schema = null)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);

        modelBuilder.Entity<ProviderClient>(b =>
        {
            b.ToTable("tars_idp_client", schema);
            b.HasKey(c => c.ClientId);
            b.Property(c => c.ClientId).HasColumnName("client_id");
            b.Property(c => c.Source).HasColumnName("source").HasConversion<string>();
            b.Property(c => c.ClientSecretHash).HasColumnName("client_secret_hash");
            b.Property(c => c.TokenEndpointAuthMethod).HasColumnName("token_endpoint_auth_method");
            b.Property(c => c.ClientName).HasColumnName("client_name");
            b.Property(c => c.ClientUri).HasColumnName("client_uri");
            b.Property(c => c.LogoUri).HasColumnName("logo_uri");
            List(b.Property(c => c.RedirectUris)).HasColumnName("redirect_uris");
            List(b.Property(c => c.GrantTypes)).HasColumnName("grant_types");
            List(b.Property(c => c.Scopes)).HasColumnName("scopes");
            b.Property(c => c.Jwks).HasColumnName("jwks");
            b.Property(c => c.JwksUri).HasColumnName("jwks_uri");
            b.Property(c => c.TlsClientAuthSubjectDn).HasColumnName("tls_client_auth_subject_dn");
            b.Property(c => c.RequirePushedAuthorizationRequests).HasColumnName("require_pushed_authorization_requests");
            b.Property(c => c.DpopBoundAccessTokens).HasColumnName("dpop_bound_access_tokens");
            b.Property(c => c.FirstParty).HasColumnName("first_party");
            b.Property(c => c.CreatedAt).HasColumnName("created_at");
            b.Ignore(c => c.IsConfidential);
        });

        modelBuilder.Entity<ProviderConsent>(b =>
        {
            b.ToTable("tars_idp_consent", schema);
            b.HasKey(c => new { c.Subject, c.ClientId });
            b.Property(c => c.Subject).HasColumnName("subject");
            b.Property(c => c.ClientId).HasColumnName("client_id");
            List(b.Property(c => c.Scopes)).HasColumnName("scopes");
            b.Property(c => c.GrantedAt).HasColumnName("granted_at");
        });

        modelBuilder.Entity<ProviderArtifact>(b =>
        {
            b.ToTable("tars_idp_artifact", schema);
            b.HasKey(a => a.Id);
            b.Property(a => a.Id).HasColumnName("id");
            b.Property(a => a.Kind).HasColumnName("kind");
            b.Property(a => a.GrantId).HasColumnName("grant_id");
            b.Property(a => a.ClientId).HasColumnName("client_id");
            b.Property(a => a.Subject).HasColumnName("subject");
            b.Property(a => a.Status).HasColumnName("status");
            b.Property(a => a.ReferenceId).HasColumnName("reference_id");
            b.Property(a => a.UserCode).HasColumnName("user_code");
            b.Property(a => a.Uid).HasColumnName("uid");
            b.Property(a => a.CreatedAt).HasColumnName("created_at");
            b.Property(a => a.ExpiresAt).HasColumnName("expires_at");
            b.Property(a => a.ConsumedAt).HasColumnName("consumed_at");
            b.Property(a => a.Payload).HasColumnName("payload");
            b.HasIndex(a => a.ReferenceId).HasDatabaseName("ix_tars_idp_artifact_reference_id");
            b.HasIndex(a => a.UserCode).HasDatabaseName("ix_tars_idp_artifact_user_code");
            b.HasIndex(a => a.Uid).HasDatabaseName("ix_tars_idp_artifact_uid");
            b.HasIndex(a => a.GrantId).HasDatabaseName("ix_tars_idp_artifact_grant_id");
            b.HasIndex(a => new { a.Subject, a.ClientId }).HasDatabaseName("ix_tars_idp_artifact_subject_client");
            b.HasIndex(a => a.ExpiresAt).HasDatabaseName("ix_tars_idp_artifact_expires_at");
        });

        return modelBuilder;
    }

    private static PropertyBuilder<IReadOnlyList<string>> List(PropertyBuilder<IReadOnlyList<string>> property)
        => property.HasConversion(
            v => string.Join(' ', v),
            v => v.Split(' ', StringSplitOptions.RemoveEmptyEntries),
            ListComparer).IsRequired();
}
