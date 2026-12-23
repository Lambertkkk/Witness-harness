/**
 * Failure classification for actionable TUI messages (ADR 0014).
 * Turns a raw exception into { kind, message, advice } so the user sees WHAT
 * went wrong and WHAT to do, instead of a bare "[出错，详见上方]".
 */
export type FailureKind =
  | "auth"
  | "billing"
  | "rate-limit"
  | "network"
  | "hang"
  | "overloaded"
  | "bad-request"
  | "aborted"
  | "tool"
  | "unknown";

export type FailureInfo = {
  kind: FailureKind;
  message: string;
  advice: string;
};

export function classifyFailure(err: unknown): FailureInfo {
  const e = err as {
    name?: string;
    message?: string;
    status?: number;
    code?: string;
    cause?: { code?: string };
  };
  const msg = e?.message ?? String(err);
  const status = e?.status;
  // Undici tucks the root-cause code into err.cause (ECONNRESET under a
  // bare "fetch failed"); adapter errors re-worded into a plain Error
  // also carry the code in the message text. Check all three homes.
  const codes = [e?.code, e?.cause?.code].filter(
    (c): c is string => typeof c === "string" && c.length > 0,
  );
  const NETWORK_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EPIPE",
    "ENETUNREACH",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_SOCKET",
  ]);

  if (e?.name === "StreamIdleTimeoutError" || /空闲超时/.test(msg)) {
    return {
      kind: "hang",
      message: msg,
      advice:
        "连接长时间无响应，已自动中断。可直接重新输入指令重试；若反复出现，检查网络代理或换一个模型（/model）。会话已保留，可用 /undo 回滚本轮改动。",
    };
  }
  // Interruption is terminal, not a transient failure to retry or
  // reword: an AbortError (user stop / watchdog abort) must classify as
  // aborted even when the wrapped message also mentions fetch/network.
  if (
    e?.name === "AbortError" ||
    codes.some((c) => c === "ABORT_ERR")
  ) {
    return {
      kind: "aborted",
      message: msg,
      advice:
        "任务已被中断。会话已保留，可直接输入新指令继续，或 /undo 回滚本轮改动。",
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    /invalid.*api.?key|unauthorized|authentication/i.test(msg)
  ) {
    return {
      kind: "auth",
      message: msg,
      advice:
        "API key 无效或权限不足。检查安装根 .env 里当前 provider 对应的 key，或用 /model 切到另一个已配置 key 的 provider。",
    };
  }
  if (
    status === 402 ||
    /insufficient[_\s-]?(?:balance|credit|quota)|exceeded[^.]{0,60}quota|quota[^.]{0,40}exceeded|payment required|billing (?:details|failed|error)/i.test(
      msg,
    )
  ) {
    return {
      kind: "billing",
      message: msg,
      advice:
        "账户余额不足（402，自动重试无法解决）。请充值或切换模型/provider 后用「重试本轮」继续，会话已保留。",
    };
  }
  if (status === 429 || /rate limit/i.test(msg)) {
    return {
      kind: "rate-limit",
      message: msg,
      advice:
        "触发限流。稍等片刻再重试，或用 /model 切换 provider；长任务可拆小以减少请求频率。",
    };
  }
  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529 ||
    /overloaded/i.test(msg)
  ) {
    return {
      kind: "overloaded",
      message: msg,
      advice:
        "服务端繁忙或错误（已自动重试）。可稍后重试，或用 /model 换一个 provider。会话已保留。",
    };
  }
  if (
    codes.some((c) => NETWORK_CODES.has(c)) ||
    /fetch failed|network|socket hang up|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_|^connection error\.?$/i.test(
      msg,
    )
  ) {
    return {
      kind: "network",
      message: msg,
      advice:
        "网络连接失败（已自动重试多次仍未恢复）。检查网络/代理与 HARNESS_BASE_URL 是否可达，再重试。会话已保留。",
    };
  }
  if (status === 400 || /invalid request|bad request/i.test(msg)) {
    return {
      kind: "bad-request",
      message: msg,
      advice:
        "请求被服务端拒绝（可能是上下文或工具参数问题）。可用 /new 开新会话，或 /model 切换 provider 再试。",
    };
  }
  if (/aborted|user aborted|signal/i.test(msg)) {
    return {
      kind: "aborted",
      message: msg,
      advice:
        "任务已被中断。会话已保留，可直接输入新指令继续，或 /undo 回滚本轮改动。",
    };
  }
  return {
    kind: "unknown",
    message: msg,
    advice:
      "任务失败但会话已保留。可直接重新输入指令重试，用 /undo 回滚本轮改动，或用 /model 换 provider 排查。",
  };
}
