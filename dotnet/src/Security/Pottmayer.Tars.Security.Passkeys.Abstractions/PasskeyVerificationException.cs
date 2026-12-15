namespace Pottmayer.Tars.Security.Passkeys.Abstractions;

/// <summary>Thrown by an engine when a response is malformed or fails a WebAuthn check.</summary>
public sealed class PasskeyVerificationException(string message, Exception? innerException = null)
    : Exception(message, innerException);
