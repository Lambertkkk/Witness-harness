import { describe, it, expect } from "vitest";
import { classifyFailure } from "../src/core/failure.js";
import {
  withIdleTimeout,
  StreamIdleTimeoutError,
} from "../src/llm/stream-watchdog.js";
import { findFlushPoint } from "../src/tools/text.js";
import { DeepSeekAdapter } from "../src/llm/deepseek.js";

describe("Failure classification (ADR 0014)", () => {
  it("classifies auth / rate-limit / overloaded with actionable advice", () => {
    expect(classifyFailure({ status: 401, message: "Unauthorized" }).kind).toBe(
      "auth",
    );
    expect(classifyFailure({ status: 429, message: "rate limit" }).kind).toBe(
      "rate-limit",
    );
    expect(classifyFailure({ status: 503, message: "overloaded" }).kind).toBe(
      "overloaded",
    );
    for (const e of [
      { status: 401, message: "x" },
      { status: 429, message: "x" },
      { status: 503, message: "x" },
    ]) {
      expect(classifyFailure(e).advice.length).toBeGreaterThan(10);
    }
  });

  it("classifies idle timeout as 'hang' and advises abort+undo", () => {
    const err = new StreamIdleTimeoutError(60000);
    const info = classifyFailure(err);
    expect(info.kind).toBe("hang");
    expect(info.advice).toContain("/undo");
  });

  it("classifies cause-chain network codes and 402 billing failures", () => {
    const causeErr = new TypeError("fetch failed");
    (causeErr as { cause?: unknown }).cause = Object.assign(
      new Error("Client network socket disconnected before secure TLS connection was established"),
      { code: "ECONNRESET" },
    );
    expect(classifyFailure(causeErr).kind).toBe("network");
    // Adapter-reworded plain Errors carry the code only in the text.
    expect(
      classifyFailure(
        new Error(
          "Trae llm_utils_chat transport error: fetch failed (ECONNRESET: socket disconnected)（模型 m @ https://x）",
        ),
      ).kind,
    ).toBe("network");
    const billing = classifyFailure({
      status: 402,
      message: "402 Insufficient Balance (request_id: abc)",
    });
    expect(billing.kind).toBe("billing");
    expect(billing.advice).toContain("余额不足");
  });

  it("classifies quota-shaped 429s as billing and aborts before network", () => {
    // M7: a 429 whose payload is a quota/billing rejection must not be
    // treated as transient rate-limiting.
    expect(
      classifyFailure({
        status: 429,
        message:
          "You exceeded your current quota, please check your plan and billing details. (insufficient_quota)",
      }).kind,
    ).toBe("billing");
    const abort = new Error("The operation was aborted");
    abort.name = "AbortError";
    expect(classifyFailure(abort).kind).toBe("aborted");
    const abortedFetch = new TypeError("fetch failed");
    abortedFetch.name = "AbortError";
    expect(classifyFailure(abortedFetch).kind).toBe("aborted");
  });

  it("classifies network / bad-request / unknown", () => {
    expect(classifyFailure({ code: "ECONNRESET", message: "reset" }).kind).toBe(
      "network",
    );
    expect(classifyFailure({ status: 400, message: "bad" }).kind).toBe(
      "bad-request",
    );
    expect(classifyFailure(new Error("something weird")).kind).toBe("unknown");
    // Every failure has non-empty advice (never a dead end).
    expect(classifyFailure(new Error("x")).advice.length).toBeGreaterThan(10);
  });
});

describe("Stream idle watchdog (ADR 0014)", () => {
  it("yields chunks normally when they arrive in time", async () => {
    async function* src() {
      yield 1;
      yield 2;
      yield 3;
    }
    const out: number[] = [];
    for await (const n of withIdleTimeout(src(), 1000)) out.push(n);
    expect(out).toEqual([1, 2, 3]);
  });

  it("throws StreamIdleTimeoutError when the source stalls", async () => {
    let onIdleCalled = false;
    async function* stalled() {
      yield 1;
      await new Promise((r) => setTimeout(r, 5000)); // never resolves in time
    }
    const got: number[] = [];
    await expect(
      (async () => {
        for await (const n of withIdleTimeout(
          stalled(),
          50,
          () => (onIdleCalled = true),
        ))
          got.push(n);
      })(),
    ).rejects.toBeInstanceOf(StreamIdleTimeoutError);
    expect(got).toEqual([1]);
    expect(onIdleCalled).toBe(true);
  });

  it("resets the timer on every chunk (slow-but-steady stream survives)", async () => {
    async function* slow() {
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 20));
        yield i;
      }
    }
    const out: number[] = [];
    for await (const n of withIdleTimeout(slow(), 100)) out.push(n);
    expect(out).toEqual([0, 1, 2]);
  });
});

describe("Progressive line flush (TUI fluidity)", () => {
  it("flushes at a newline", () => {
    expect(findFlushPoint("hello\nworld", 80)).toBe(6);
  });
  it("flushes at a natural breakpoint within width", () => {
    const s = "这是一段很长的话，后面还有内容但是没换行";
    // Width 40 leaves room for the comma (中文双宽), so the last breakpoint wins.
    const p = findFlushPoint(s, 40);
    expect(p).toBeGreaterThan(0);
    expect(s.slice(0, p)).toContain("，");
  });
  it("cuts at width when no breakpoint fits", () => {
    const s = "abcdefghijklmnopqrstuvwxyz";
    const p = findFlushPoint(s, 10);
    expect(p).toBe(10);
    expect(s.slice(0, p)).toBe("abcdefghij");
  });
  it("returns -1 when nothing to flush yet", () => {
    expect(findFlushPoint("短", 80)).toBe(-1);
  });
});

describe("DeepSeekAdapter stream retry behavior", () => {
  it("re-throws immediately if an error occurs mid-stream after chunks have been yielded", async () => {
    const cfg = {
      apiKey: "test",
      baseURL: "http://localhost",
      model: "test",
      provider: "deepseek",
    } as any;
    const adapter = new DeepSeekAdapter(cfg);
    let attempts = 0;
    (adapter as any).streamOnce = async function* () {
      attempts++;
      yield { type: "text", text: "chunk1" };
      const err = new Error("Connection reset mid-stream");
      (err as any).code = "ECONNRESET";
      throw err;
    };

    const chunks: any[] = [];
    await expect(async () => {
      for await (const c of adapter.stream([], [], new AbortController().signal)) {
        chunks.push(c);
      }
    }).rejects.toThrow("Connection reset mid-stream");

    expect(chunks).toHaveLength(1);
    expect(attempts).toBe(1); // did NOT retry and duplicate!
  });

  it("retries if an error occurs before any chunk is yielded", async () => {
    const cfg = {
      apiKey: "test",
      baseURL: "http://localhost",
      model: "test",
      provider: "deepseek",
    } as any;
    const adapter = new DeepSeekAdapter(cfg);
    let attempts = 0;
    (adapter as any).streamOnce = async function* () {
      attempts++;
      if (attempts === 1) {
        const err = new Error("Gateway timeout");
        (err as any).status = 502;
        throw err;
      }
      yield { type: "text", text: "ok" };
      return { finishReason: "stop" };
    };

    const chunks: any[] = [];
    for await (const c of adapter.stream([], [], new AbortController().signal)) {
      chunks.push(c);
    }
    expect(attempts).toBe(2);
    expect(chunks).toHaveLength(1);
  });

  it("retries a wrapped fetch failure (ECONNRESET in err.cause) before any chunk", async () => {
    const cfg = {
      apiKey: "test",
      baseURL: "http://localhost",
      model: "test",
      provider: "deepseek",
    } as any;
    const adapter = new DeepSeekAdapter(cfg);
    adapter.retryDelaysMs = [1, 1, 1, 1];
    const retries: Array<[number, number, number, number | undefined]> = [];
    adapter.onRetry = (attempt, maxRetries, delayMs, status) => {
      retries.push([attempt, maxRetries, delayMs, status]);
    };
    let attempts = 0;
    (adapter as any).streamOnce = async function* () {
      attempts++;
      if (attempts === 1) {
        const cause = Object.assign(new Error("socket disconnected before TLS"), {
          code: "ECONNRESET",
        });
        const err = new TypeError("fetch failed") as Error & { cause?: unknown };
        err.cause = cause;
        throw err;
      }
      yield { type: "text", text: "ok" };
      return { finishReason: "stop" };
    };

    const chunks: any[] = [];
    for await (const c of adapter.stream([], [], new AbortController().signal)) {
      chunks.push(c);
    }
    expect(attempts).toBe(2);
    expect(retries).toEqual([[1, 4, 1, undefined]]);
  });

  it("does not retry 402 Insufficient Balance", async () => {
    const cfg = {
      apiKey: "test",
      baseURL: "http://localhost",
      model: "test",
      provider: "deepseek",
    } as any;
    const adapter = new DeepSeekAdapter(cfg);
    adapter.retryDelaysMs = [1, 1, 1, 1];
    let attempts = 0;
    (adapter as any).streamOnce = async function* () {
      attempts++;
      const err = new Error("402 Insufficient Balance") as Error & { status?: number };
      err.status = 402;
      throw err;
    };

    await expect(async () => {
      for await (const _c of adapter.stream([], [], new AbortController().signal)) {
        /* no chunks expected */
      }
    }).rejects.toThrow("402 Insufficient Balance");
    expect(attempts).toBe(1);
  });

  it("does not retry a quota-shaped 429 (billing fails fast)", async () => {
    const cfg = {
      apiKey: "test",
      baseURL: "http://localhost",
      model: "test",
      provider: "deepseek",
    } as any;
    const adapter = new DeepSeekAdapter(cfg);
    adapter.retryDelaysMs = [1, 1, 1, 1];
    let attempts = 0;
    (adapter as any).streamOnce = async function* () {
      attempts++;
      const err = new Error(
        "You exceeded your current quota, please check your plan and billing details.",
      ) as Error & { status?: number };
      err.status = 429;
      throw err;
    };

    await expect(async () => {
      for await (const _c of adapter.stream([], [], new AbortController().signal)) {
        /* no chunks expected */
      }
    }).rejects.toThrow("exceeded your current quota");
    expect(attempts).toBe(1);
  });

  it("honors Retry-After on retryable HTTP errors, capped at last backoff", async () => {
    const cfg = {
      apiKey: "test",
      baseURL: "http://localhost",
      model: "test",
      provider: "deepseek",
    } as any;
    const adapter = new DeepSeekAdapter(cfg);
    adapter.retryDelaysMs = [5, 5000, 5000, 5000];
    const retries: Array<[number, number, number, number | undefined]> = [];
    adapter.onRetry = (attempt, maxRetries, delayMs, status) => {
      retries.push([attempt, maxRetries, delayMs, status]);
    };
    let attempts = 0;
    (adapter as any).streamOnce = async function* () {
      attempts++;
      if (attempts === 1) {
        const err = new Error("429 rate limit") as Error & {
          status?: number;
          headers?: Headers;
        };
        err.status = 429;
        err.headers = new Headers({ "retry-after": "1" });
        throw err;
      }
      yield { type: "text", text: "ok" };
      return { finishReason: "stop" };
    };

    const chunks: any[] = [];
    for await (const c of adapter.stream([], [], new AbortController().signal)) {
      chunks.push(c);
    }
    expect(attempts).toBe(2);
    expect(retries).toEqual([[1, 4, 1000, 429]]);
  });
});
