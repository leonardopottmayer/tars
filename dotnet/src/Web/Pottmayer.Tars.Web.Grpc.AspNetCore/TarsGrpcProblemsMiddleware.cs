using System.Text.Json;
using Grpc.Core;
using Microsoft.AspNetCore.Http;
using Pottmayer.Tars.Web.Grpc.Abstractions;
using Pottmayer.Tars.Web.Http;
using Pottmayer.Tars.Web.Http.Abstractions;

namespace Pottmayer.Tars.Web.Grpc.AspNetCore;

/// <summary>
/// For gRPC requests only: a refusal that a middleware answers the HTTP way (a <c>401</c> from authentication, a <c>403</c>
/// <c>Tars.TenantMismatch</c>, a <c>429</c>, with or without a Problem Details body) goes out as the gRPC status of that
/// problem instead, so a gRPC client reads the Tars error. Calls that reach a service are left alone.
/// </summary>
internal sealed class TarsGrpcProblemsMiddleware(RequestDelegate next, IGrpcErrorMapper errors)
{
    public async Task InvokeAsync(HttpContext context)
    {
        if (!context.Request.ContentType?.StartsWith("application/grpc", StringComparison.Ordinal) ?? true)
        {
            await next(context);
            return;
        }

        var response = context.Response;
        var body = new CapturingStream(response.Body, response);
        response.Body = body;
        var refused = 0;
        response.OnStarting(() =>
        {
            if (response.StatusCode != StatusCodes.Status200OK)
            {
                // Headers go now, without grpc-status: the status follows in the trailers.
                refused = response.StatusCode;
                body.Capture = true;
                response.StatusCode = StatusCodes.Status200OK;
                response.ContentType = "application/grpc";
                response.Headers.ContentLength = null;
            }
            return Task.CompletedTask;
        });

        try
        {
            await next(context);
        }
        finally
        {
            // What the endpoint left in the body's pipe goes out before the original body comes back.
            await response.BodyWriter.FlushAsync();
            response.Body = body.Inner;
        }

        if (!response.HasStarted && response.StatusCode != StatusCodes.Status200OK)
        {
            // Nothing written (a bare challenge): a trailers-only answer.
            var status = errors.ToRpcException(ProblemFor(response.StatusCode, null));
            response.StatusCode = StatusCodes.Status200OK;
            response.ContentType = "application/grpc";
            foreach (var (key, value) in StatusHeaders(status))
                response.Headers[key] = value;
        }
        else if (refused != 0)
        {
            var status = errors.ToRpcException(ProblemFor(refused, body.Captured));
            foreach (var (key, value) in StatusHeaders(status))
                response.AppendTrailer(key, value);
        }
    }

    private static HttpProblem ProblemFor(int status, byte[]? body)
    {
        try
        {
            if (body is { Length: > 0 } && JsonSerializer.Deserialize<HttpProblem>(body) is { Code: not null } problem)
                return problem;
        }
        catch (JsonException)
        {
            // Not a Problem Details body (the envelope error format, plain text): the status alone.
        }

        var code = status switch
        {
            400 => TarsErrorCodes.Validation,
            401 => TarsErrorCodes.Unauthorized,
            403 => TarsErrorCodes.Forbidden,
            404 => TarsErrorCodes.NotFound,
            409 => TarsErrorCodes.Conflict,
            422 => TarsErrorCodes.Business,
            429 => TarsErrorCodes.RateLimited,
            >= 500 => TarsErrorCodes.InternalServerError,
            _ => TarsErrorCodes.HttpError,
        };
        return new HttpProblem { Title = DefaultHttpErrorMapper.TitleFor(status), Status = status, Code = code };
    }

    private static IEnumerable<(string Key, string Value)> StatusHeaders(RpcException status)
    {
        yield return ("grpc-status", ((int)status.StatusCode).ToString(System.Globalization.CultureInfo.InvariantCulture));
        yield return ("grpc-message", Uri.EscapeDataString(status.Status.Detail));
        if (status.Trailers.GetValueBytes("grpc-status-details-bin") is { } details)
            yield return ("grpc-status-details-bin", Convert.ToBase64String(details).TrimEnd('='));
    }

    /// <summary>
    /// Passes writes through, unless the response is a refusal: then keeps them, to read the problem from. The response is
    /// started before the first write, so the decision (made when it starts) comes first.
    /// </summary>
    private sealed class CapturingStream(Stream inner, HttpResponse response) : Stream
    {
        private readonly MemoryStream _captured = new();
        public Stream Inner => inner;
        public bool Capture { get; set; }
        public byte[] Captured => _captured.ToArray();

        public override void Write(byte[] buffer, int offset, int count)
            => WriteAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();

        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            if (!response.HasStarted)
                await response.StartAsync(cancellationToken);
            if (Capture)
                _captured.Write(buffer.Span);
            else
                await inner.WriteAsync(buffer, cancellationToken);
        }

        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
            => WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override void Flush() { if (!Capture) inner.Flush(); }
        public override Task FlushAsync(CancellationToken cancellationToken) => Capture ? Task.CompletedTask : inner.FlushAsync(cancellationToken);
        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
    }
}
