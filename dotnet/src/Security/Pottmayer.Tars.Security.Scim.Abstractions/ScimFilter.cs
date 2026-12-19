namespace Pottmayer.Tars.Security.Scim.Abstractions;

/// <summary>A parsed filter (RFC 7644, section 3.4.2.2), the tree spec/scim.md fixes. <c>Path</c> keeps its spelling.</summary>
public abstract record ScimFilter;

/// <summary><c>eq ne co sw ew gt ge lt le</c>; <see cref="Value"/> is a string, a decimal, a bool or null.</summary>
public sealed record ScimComparison(string Op, string Path, object? Value) : ScimFilter;

/// <summary><c>pr</c>: the attribute has a value.</summary>
public sealed record ScimPresent(string Path) : ScimFilter;

/// <summary><c>and</c> or <c>or</c>.</summary>
public sealed record ScimLogical(string Op, ScimFilter Left, ScimFilter Right) : ScimFilter;

public sealed record ScimNot(ScimFilter Filter) : ScimFilter;

/// <summary><c>emails[type eq "work"]</c>: some value of the multi-valued attribute matches the inner filter.</summary>
public sealed record ScimValuePath(string Path, ScimFilter Filter) : ScimFilter;
