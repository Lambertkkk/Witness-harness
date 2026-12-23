"use strict";

// Development-only helper for the isolated Witness test instance (CDP port 9333).
// Usage: node test/cdp-eval.cjs "<javascript expression>"

async function main() {
  const expression = process.argv[2];
  if (!expression) throw new Error("expression argument required");
  const port = Number(process.env.CDP_PORT || 9333);
  const targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) })
    .then((response) => response.json());
  const target = targets.find((t) => t.type === "page" && t.title === "Witness Desktop");
  if (!target) throw new Error("Witness Desktop CDP target not found");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const id = 1;
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP evaluate timeout")), 25_000);
    socket.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.id !== id) return;
      clearTimeout(timer);
      resolve(message);
    });
    socket.send(JSON.stringify({
      id,
      method: "Runtime.evaluate",
      params: { expression, awaitPromise: true, returnByValue: true },
    }));
  });
  socket.close();
  if (result.error) throw new Error(JSON.stringify(result.error));
  if (result.result?.exceptionDetails) {
    throw new Error(JSON.stringify(result.result.exceptionDetails));
  }
  const value = result.result?.result?.value;
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
