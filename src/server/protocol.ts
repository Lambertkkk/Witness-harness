/**
 * Minimal stdio JSONL JSON-RPC protocol used by `witness --server`.
 *
 * This is intentionally small and ACP-shaped:
 *   - client requests   -> { id, method, params }
 *   - responses         -> { id, result } | { id, error }
 *   - notifications     -> { method, params }              (no id)
 *   - server requests   -> { id, method, params }          (client must reply)
 *
 * Wire framing is newline-delimited JSON, one message per line.
 */

export type RpcId = string | number;

export interface RpcRequest<T = unknown> {
  id: RpcId;
  method: string;
  params?: T;
}

export interface RpcResponse<T = unknown> {
  id: RpcId;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export interface RpcNotification<T = unknown> {
  method: string;
  params?: T;
}

export type RpcMessage = RpcRequest | RpcResponse | RpcNotification;

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export const JSONRPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export function isRequest(msg: RpcMessage): msg is RpcRequest {
  return (
    typeof msg === "object" &&
    msg !== null &&
    "id" in msg &&
    "method" in msg &&
    (msg as RpcRequest).id !== undefined &&
    (msg as RpcRequest).id !== null
  );
}

export function isResponse(msg: RpcMessage): msg is RpcResponse {
  return (
    typeof msg === "object" &&
    msg !== null &&
    "id" in msg &&
    !("method" in msg) &&
    (msg as RpcResponse).id !== undefined
  );
}

export function isNotification(msg: RpcMessage): msg is RpcNotification {
  return (
    typeof msg === "object" &&
    msg !== null &&
    !("id" in msg) &&
    "method" in msg
  );
}

/** Split a stream of UTF-8 text into JSONL messages. */
export class JsonLineReader {
  private buf = "";
  private droppingOversized = false;

  /** Hard cap on one undelimited frame (base64 image prompts included). */
  static readonly MAX_FRAME_BYTES = 32 * 1024 * 1024;

  push(chunk: string | Buffer): RpcMessage[] {
    this.buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const out: RpcMessage[] = [];
    const oversizeError = () =>
      ({
        id: 0,
        error: {
          code: JSONRPC_ERRORS.PARSE_ERROR,
          message: `Frame exceeds ${JsonLineReader.MAX_FRAME_BYTES} bytes`,
        },
      }) as RpcResponse;

    // A previous chunk began an oversized, newline-free frame. Discard its
    // remainder without accumulating it, then resume parsing after the newline.
    if (this.droppingOversized) {
      const end = this.buf.indexOf("\n");
      if (end < 0) {
        this.buf = "";
        return out;
      }
      this.buf = this.buf.slice(end + 1);
      this.droppingOversized = false;
    }

    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (Buffer.byteLength(line, "utf8") > JsonLineReader.MAX_FRAME_BYTES) {
        // Cap EVERY line, not just the first one in a chunk.
        out.push(oversizeError());
        continue;
      }
      const raw = line.trim();
      if (!raw) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(raw);
      } catch {
        out.push({
          id: 0,
          error: {
            code: JSONRPC_ERRORS.PARSE_ERROR,
            message: "Invalid JSON",
          },
        } as RpcResponse);
        continue;
      }
      if (!msg || typeof msg !== "object") {
        out.push({
          id: 0,
          error: {
            code: JSONRPC_ERRORS.INVALID_REQUEST,
            message: "Message must be an object",
          },
        } as RpcResponse);
        continue;
      }
      out.push(msg as RpcMessage);
    }
    if (this.buf.length > JsonLineReader.MAX_FRAME_BYTES) {
      // UTF-8 bytes >= code units, so length > cap already proves the pending
      // frame cannot fit. Drop the partial frame now rather than buffering more.
      this.buf = "";
      this.droppingOversized = true;
      out.push(oversizeError());
    }
    return out;
  }

  /** Parse any trailing non-newline-terminated JSON line at EOF. */
  flush(): RpcMessage[] {
    const raw = this.buf.trim();
    this.buf = "";
    if (this.droppingOversized) {
      this.droppingOversized = false;
      return [];
    }
    if (!raw) return [];
    if (Buffer.byteLength(raw, "utf8") > JsonLineReader.MAX_FRAME_BYTES) {
      return [
        {
          id: 0,
          error: {
            code: JSONRPC_ERRORS.PARSE_ERROR,
            message: `Frame exceeds ${JsonLineReader.MAX_FRAME_BYTES} bytes`,
          },
        } as RpcResponse,
      ];
    }
    try {
      return [JSON.parse(raw) as RpcMessage];
    } catch {
      return [
        {
          id: 0,
          error: {
            code: JSONRPC_ERRORS.PARSE_ERROR,
            message: "Invalid JSON",
          },
        } as RpcResponse,
      ];
    }
  }
}

/** Write one JSON object per line to stdout, never polluting protocol bytes. */
export class JsonLineWriter {
  constructor(private readonly write: (line: string) => void) {}

  send(msg: RpcMessage): void {
    this.write(JSON.stringify(msg) + "\n");
  }

  respond(id: RpcId, result: unknown): void {
    this.send({ id, result } as RpcResponse);
  }

  fail(id: RpcId, code: number, message: string, data?: unknown): void {
    this.send({ id, error: { code, message, data } } as RpcResponse);
  }

  notify(method: string, params?: unknown): void {
    this.send({ method, params } as RpcNotification);
  }
}
