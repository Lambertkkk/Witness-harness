import { describe, expect, it } from "vitest";
import {
  TRANSPORT_RETRY_DELAYS_MS,
  isRetryableHttpStatus,
  isRetryableTransportError,
  parseRetryAfterMs,
  retryDelayMs,
  sleepRetryDelay,
} from "../src/llm/retry.js";

function fetchFailed(code: string): Error {
  const cause = new Error(
    `Client network socket disconnected before secure TLS connection was established`,
  );
  (cause as { code?: string }).code = code;
  const err = new TypeError("fetch failed");
  (err as { cause?: unknown }).cause = cause;
  return err;
}

describe("transport retry policy (retry.ts)", () => {
  it("recognizes undici failures hidden in err.cause.code", () => {
    expect(isRetryableTransportError(fetchFailed("ECONNRESET"))).toBe(true);
    expect(isRetryableTransportError(fetchFailed("ENOTFOUND"))).toBe(true);
    expect(isRetryableTransportError(fetchFailed("UND_ERR_SOCKET"))).toBe(true);
  });

  it("recognizes code-less fetch failures and SDK connection errors by message", () => {
    expect(isRetryableTransportError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableTransportError(new Error("Connection error."))).toBe(
      true,
    );
    expect(isRetryableTransportError(new Error("socket hang up"))).toBe(true);
  });

  it("does not retry aborts or unrelated errors", () => {
    const aborted = new Error("The operation was aborted");
    aborted.name = "AbortError";
    expect(isRetryableTransportError(aborted)).toBe(false);
    expect(
      isRetryableTransportError(new Error("402 Insufficient Balance")),
    ).toBe(false);
    expect(isRetryableTransportError(new Error("401 Unauthorized"))).toBe(
      false,
    );
    const badUrl = new TypeError("Failed to parse URL from https://x");
    expect(isRetryableTransportError(badUrl)).toBe(false);
  });

  it("retries only transient HTTP statuses — never 402/401/400", () => {
    for (const s of [408, 429, 500, 502, 503, 504, 529]) {
      expect(isRetryableHttpStatus(s)).toBe(true);
    }
    for (const s of [200, 400, 401, 402, 403, 404, 422]) {
      expect(isRetryableHttpStatus(s)).toBe(false);
    }
    expect(isRetryableHttpStatus(undefined)).toBe(false);
  });

  it("backs off 1s/2s/4s/8s and clamps past the end of the schedule", () => {
    expect(TRANSPORT_RETRY_DELAYS_MS).toEqual([1000, 2000, 4000, 8000]);
    expect(retryDelayMs(1)).toBe(1000);
    expect(retryDelayMs(2)).toBe(2000);
    expect(retryDelayMs(4)).toBe(8000);
    expect(retryDelayMs(9)).toBe(8000);
    expect(retryDelayMs(1, [5])).toBe(5);
    expect(retryDelayMs(3, [])).toBe(0);
  });

  it("sleepRetryDelay resolves false after the wait and true immediately on abort", async () => {
    const t0 = Date.now();
    expect(await sleepRetryDelay(30, new AbortController().signal)).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25);

    const ctrl = new AbortController();
    const waiting = sleepRetryDelay(60_000, ctrl.signal);
    const abortAt = Date.now();
    setTimeout(() => ctrl.abort(), 20);
    expect(await waiting).toBe(true);
    expect(Date.now() - abortAt).toBeLessThan(1000);
  });

  it("parses Retry-After in delta-seconds and HTTP-date forms", () => {
    const now = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");
    expect(parseRetryAfterMs("3", now)).toBe(3000);
    expect(parseRetryAfterMs("Wed, 21 Oct 2015 07:28:05 GMT", now)).toBe(5000);
    expect(parseRetryAfterMs("Wed, 21 Oct 2015 07:27:00 GMT", now)).toBe(0);
    expect(parseRetryAfterMs("garbage", now)).toBeUndefined();
    expect(parseRetryAfterMs(null, now)).toBeUndefined();
  });
});
