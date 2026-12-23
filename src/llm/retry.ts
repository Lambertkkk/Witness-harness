/**
 * Shared transient-failure retry policy for every wire adapter.
 *
 * One policy, three call sites (DeepSeekAdapter.stream, TraeAdapter's
 * llm_utils_chat loop, and anything built on them):
 *  - transport failures (fetch rejected, TLS/reset/DNS blips — the root
 *    cause rides in `err.cause.code` under undici, and the OpenAI SDK
 *    wraps it again) retry on the SAME request;
 *  - HTTP 408/429/5xx retry with backoff (server `Retry-After` wins,
 *    capped at the last backoff step);
 *  - everything else fails fast — notably 402 (insufficient balance),
 *    401/403 (auth), 400/422 (who only get their dedicated degradation
 *    retries in TraeAdapter). Retrying a billing/auth rejection just
 *    burns requests until the turn times out.
 *
 * Budget: 4 retries, 1s+2s+4s+8s of waiting (~15s per attempt series;
 * Trae's two SOLO functions run the series twice, ~30s total). Every
 * wait is abortable so the stop button stays responsive mid-backoff.
 */
import { classifyFailure } from "../core/failure.js";

export const TRANSPORT_RETRY_DELAYS_MS: readonly number[] = [
  1_000, 2_000, 4_000, 8_000,
];

const TRANSPORT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETRESET",
  "ERR_NETWORK",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const TRANSPORT_MESSAGE =
  /fetch failed|socket hang up|network (error|failure)|connection (error|reset|closed|refused|timed out)|timed? ?out|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_/i;

const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);

type CodedError = {
  code?: unknown;
  cause?: unknown;
  name?: unknown;
  message?: unknown;
};

function codesInChain(err: unknown): string[] {
  const codes: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; cur != null && depth < 5; depth++) {
    const e = cur as CodedError;
    if (typeof e.code === "string" && e.code) codes.push(e.code.toUpperCase());
    cur = e.cause;
  }
  return codes;
}

/** True for errors worth re-sending the identical request after a pause. */
export function isRetryableTransportError(err: unknown): boolean {
  // A deliberate abort is never transient — callers check their own
  // signal too, but an aborted fetch from some other controller (idle
  // watchdog) must not spin the retry loop either.
  const name = (err as CodedError | null)?.name;
  if (name === "AbortError" || name === "TimeoutError") return false;
  if (codesInChain(err).some((c) => TRANSPORT_CODES.has(c))) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return TRANSPORT_MESSAGE.test(msg);
}

/** True for HTTP statuses where the same request may succeed shortly. */
export function isRetryableHttpStatus(status: number | undefined): boolean {
  return status !== undefined && RETRYABLE_HTTP_STATUS.has(status);
}

/** Backoff for the n-th retry (1-based), clamped to the last step. */
export function retryDelayMs(
  retry: number,
  delays: readonly number[] = TRANSPORT_RETRY_DELAYS_MS,
): number {
  if (delays.length === 0) return 0;
  const idx = Math.min(Math.max(retry, 1) - 1, delays.length - 1);
  return delays[idx]!;
}

/**
 * Wait out a backoff unless the caller aborts first. Resolves true when
 * aborted (timer cleared immediately), false after the full delay —
 * callers then re-throw their original error instead of retrying.
 */
export function sleepRetryDelay(
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(signal?.aborted ?? false);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(true);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Parse a `Retry-After` header (delta-seconds or HTTP-date). Returns
 * undefined when absent/unparseable; callers cap the result to their
 * own budget so a hostile/absurd header can't park a turn.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (!header) return undefined;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const at = Date.parse(header);
  if (!Number.isNaN(at)) return Math.max(0, at - now);
  return undefined;
}

/**
 * True for billing/quota rejections — 402s and quota-shaped 429s
 * ("insufficient_quota", "exceeded your current quota"). Resending the
 * identical request cannot heal these, so adapters must fail fast
 * instead of burning the retry budget (audit M7).
 */
export function isBillingError(err: unknown): boolean {
  return classifyFailure(err).kind === "billing";
}

/**
 * Extract a server `Retry-After` from an SDK/HTTP error's headers —
 * `Headers` instances (`.get`) and plain objects both occur across
 * adapters. Returns undefined when absent/unparseable.
 */
export function retryAfterMsFromError(
  err: unknown,
  now: number = Date.now(),
): number | undefined {
  const candidates: unknown[] = [
    (err as { headers?: unknown } | null)?.headers,
    (err as { response?: { headers?: unknown } } | null)?.response
      ?.headers,
  ];
  for (const h of candidates) {
    if (!h) continue;
    const getter = (h as { get?: unknown }).get;
    if (typeof getter === "function") {
      const v = (getter as (k: string) => string | null).call(
        h,
        "retry-after",
      );
      if (v) return parseRetryAfterMs(v, now);
    } else if (typeof h === "object") {
      for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
        if (
          k.toLowerCase() === "retry-after" &&
          typeof v === "string" &&
          v.length > 0
        ) {
          return parseRetryAfterMs(v, now);
        }
      }
    }
  }
  return undefined;
}
