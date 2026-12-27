const textEncoder = new TextEncoder();

/** Standard gRPC status codes */
export const GrpcStatus = {
  OK: 0,
  CANCELLED: 1,
  UNKNOWN: 2,
  INVALID_ARGUMENT: 3,
  DEADLINE_EXCEEDED: 4,
  NOT_FOUND: 5,
  ALREADY_EXISTS: 6,
  PERMISSION_DENIED: 7,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  ABORTED: 10,
  OUT_OF_RANGE: 11,
  UNIMPLEMENTED: 12,
  INTERNAL: 13,
  UNAVAILABLE: 14,
  DATA_LOSS: 15,
  UNAUTHENTICATED: 16,
} as const;

export type GrpcStatusCode = (typeof GrpcStatus)[keyof typeof GrpcStatus];

/**
 * Encode a gRPC / gRPC-Web length-prefixed frame:
 * [flags: 1 byte] [length: 4 bytes big-endian] [payload]
 */
export function encodeGrpcFrame(payload: Uint8Array, isTrailer = false): Uint8Array {
  const frame = new Uint8Array(5 + payload.byteLength);
  frame[0] = isTrailer ? 0x80 : 0x00;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(1, payload.byteLength, false);
  frame.set(payload, 5);
  return frame;
}

/**
 * Encode a gRPC-Web trailer frame containing grpc-status and optional grpc-message.
 */
export function encodeTrailerFrame(status: GrpcStatusCode, message = ''): Uint8Array {
  let text = `grpc-status: ${status}\r\n`;
  if (message) {
    // Percent-encode message per gRPC HTTP2 spec (safe ASCII)
    text += `grpc-message: ${encodeURIComponent(message)}\r\n`;
  }
  return encodeGrpcFrame(textEncoder.encode(text), true);
}

/**
 * Parse a single length-prefixed gRPC frame from a request body.
 */
export function decodeFirstGrpcFrame(body: Uint8Array): Uint8Array {
  if (body.byteLength < 5) {
    throw new Error('Invalid gRPC frame: body shorter than 5 bytes');
  }
  const flag = body[0];
  if (flag !== 0x00) {
    throw new Error(`Unsupported gRPC frame flag: 0x${flag.toString(16)} (compression is not supported)`);
  }
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const length = view.getUint32(1, false);
  if (5 + length > body.byteLength) {
    throw new Error(`Truncated gRPC frame: expected ${length} bytes, got ${body.byteLength - 5}`);
  }
  return body.subarray(5, 5 + length);
}

/**
 * Resolve the response content-type matching the caller's request.
 * Cloudflare Workers automatically translates native `application/grpc` to/from gRPC-Web.
 */
export function resolveGrpcContentType(request: Request): string {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('application/grpc-web+proto')) return 'application/grpc-web+proto';
  if (ct.startsWith('application/grpc-web')) return 'application/grpc-web+proto';
  return 'application/grpc-web+proto';
}

export function grpcCorsHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers':
      'Content-Type, X-Grpc-Web, X-User-Agent, Grpc-Timeout, Authorization',
    'access-control-expose-headers': 'Grpc-Status, Grpc-Message',
  };
}

function streamFromFrames(frames: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(frame);
      }
      controller.close();
    },
  });
}

export function grpcUnaryResponse(
  request: Request,
  messageBytes: Uint8Array,
  status: GrpcStatusCode = GrpcStatus.OK,
  message = ''
): Response {
  const dataFrame = encodeGrpcFrame(messageBytes, false);
  const trailerFrame = encodeTrailerFrame(status, message);

  // IMPORTANT: Always return a ReadableStream (no content-length header).
  // Cloudflare's native-gRPC <-> gRPC-Web edge translator fails to extract
  // the 0x80 trailer frame into HTTP/2 trailers on buffered responses that
  // carry a Content-Length header.
  return new Response(streamFromFrames([dataFrame, trailerFrame]), {
    status: 200,
    headers: {
      'content-type': resolveGrpcContentType(request),
      'cache-control': 'no-store',
      ...grpcCorsHeaders(),
    },
  });
}

export function grpcErrorResponse(
  request: Request,
  status: GrpcStatusCode,
  message: string
): Response {
  return new Response(streamFromFrames([encodeTrailerFrame(status, message)]), {
    status: 200,
    headers: {
      'content-type': resolveGrpcContentType(request),
      'cache-control': 'no-store',
      ...grpcCorsHeaders(),
    },
  });
}

export function grpcStreamResponse(
  request: Request,
  handler: (emit: (messageBytes: Uint8Array) => void) => Promise<{ status?: GrpcStatusCode; message?: string } | void>
): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  const emit = (messageBytes: Uint8Array) => {
    void writer.write(encodeGrpcFrame(messageBytes, false));
  };

  (async () => {
    try {
      const outcome = await handler(emit);
      const status = outcome?.status ?? GrpcStatus.OK;
      const message = outcome?.message ?? '';
      await writer.write(encodeTrailerFrame(status, message));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await writer.write(encodeTrailerFrame(GrpcStatus.INTERNAL, msg));
    } finally {
      await writer.close();
    }
  })();

  return new Response(readable, {
    status: 200,
    headers: {
      'content-type': resolveGrpcContentType(request),
      'cache-control': 'no-store',
      ...grpcCorsHeaders(),
    },
  });
}
