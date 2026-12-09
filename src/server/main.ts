#!/usr/bin/env node
/**
 * `witness --server`: stdio JSONL JSON-RPC server.
 *
 * All protocol bytes go to stdout; diagnostics go to stderr so they never
 * corrupt the wire. The harness core is imported directly (no subprocess).
 */
import { JsonLineReader, JsonLineWriter, type RpcMessage } from "./protocol.js";
import { AcpAdapter } from "./acp-adapter.js";

export async function startServer(): Promise<void> {
  const reader = new JsonLineReader();
  const writer = new JsonLineWriter((line) => process.stdout.write(line));
  const adapter = new AcpAdapter(writer);

  const onMessage = async (msg: RpcMessage) => {
    await adapter.handle(msg);
  };

  process.stdin.setEncoding("utf8");
  process.stdin.resume();
  process.stdin.on("data", (chunk) => {
    const messages = reader.push(chunk);
    for (const msg of messages) void onMessage(msg);
  });
  process.stdin.on("end", () => {
    for (const msg of reader.flush()) void onMessage(msg);
  });

  // A terminal (or a cancelled run) must not keep child processes alive after
  // the client disappears.
  const shutdown = () => {
    adapter.dispose();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  process.stderr.write("witness server ready\n");
}

if (process.argv[1]?.endsWith("server/main") || process.argv[1]?.endsWith("server/main.js")) {
  void startServer();
}
