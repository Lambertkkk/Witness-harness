/**
 * ADR 0028 — `surface/replace` must project AT THE POSITION IT REPLACES.
 *
 * The event is append-only, so its own `seq` is at the END of the log, while
 * `startSeq..endSeq` point at the region it masks. A naive projection emits the
 * summary when it reaches the event's own seq, i.e. AFTER everything that
 * followed the masked region — the model then sees turn 1's summary placed
 * after turn 2, a timeline inversion.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "../src/core/session.js";
import { loadConfig } from "../src/core/config.js";
import type { Config } from "../src/core/types.js";

let dir = "";
let cfg: Config;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lh-surface-"));
  cfg = loadConfig({
    cwd: dir,
    workspaceRoot: dir,
    apiKey: "sk-test",
    sessionsDir: join(dir, ".harness", "sessions"),
  } as unknown as Partial<Config>);
});

afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* windows lock */
  }
});

describe("surface/replace projection order (ADR 0028)", () => {
  it("REGRESSION: the summary appears where the masked turns were, not at the end", () => {
    const s = Session.create(cfg);

    // Turn 1 (masked later): user -> assistant+tool -> result
    s.append({
      type: "item/user",
      turnId: "t1",
      content: "User msg 1",
    } as never);
    s.append({
      type: "item/assistant",
      turnId: "t1",
      content: "Assistant 1",
      tool_calls: [{ id: "c1", name: "read_file", arguments: "{}" }],
    } as never);
    s.append({
      type: "item/toolResult",
      turnId: "t1",
      callId: "c1",
      content: "Result 1",
    } as never);

    // Turn 2 (must stay AFTER the summary)
    s.append({
      type: "item/user",
      turnId: "t2",
      content: "User msg 2",
    } as never);
    s.append({
      type: "item/assistant",
      turnId: "t2",
      content: "Assistant 2",
    } as never);

    // Compact turn 1. This event's OWN seq lands at the end of the log.
    s.append({
      type: "surface/replace",
      startSeq: 2,
      endSeq: 4,
      by: "prune",
      summary: "Summary of Turn 1",
    } as never);

    const msgs = s.deriveMessages();
    const texts = msgs.map((m) => String(m.content ?? ""));

    const summaryIdx = texts.findIndex((t) => t.includes("Summary of Turn 1"));
    const turn2Idx = texts.findIndex((t) => t.includes("User msg 2"));

    expect(summaryIdx, "summary must be present").toBeGreaterThanOrEqual(0);
    expect(turn2Idx, "turn 2 must be present").toBeGreaterThanOrEqual(0);

    // The whole point: the summary of turn 1 must come BEFORE turn 2.
    expect(
      summaryIdx,
      `timeline inverted: summary@${summaryIdx} turn2@${turn2Idx} in ${JSON.stringify(texts)}`,
    ).toBeLessThan(turn2Idx);

    // And the masked originals must be gone.
    expect(texts.some((t) => t.includes("User msg 1"))).toBe(false);
    expect(texts.some((t) => t.includes("Result 1"))).toBe(false);
  });

  it("a summary replaces the masked region in place, keeping later turns intact", () => {
    const s = Session.create(cfg);
    s.append({ type: "item/user", turnId: "t1", content: "A" } as never);
    s.append({ type: "item/assistant", turnId: "t1", content: "B" } as never);
    s.append({ type: "item/user", turnId: "t2", content: "C" } as never);
    s.append({ type: "item/assistant", turnId: "t2", content: "D" } as never);
    s.append({
      type: "surface/replace",
      startSeq: 2,
      endSeq: 3,
      by: "prune",
      summary: "SUM",
    } as never);

    const texts = s.deriveMessages().map((m) => String(m.content ?? ""));
    expect(texts).toEqual(["[此前对话的摘要]\nSUM", "C", "D"]);
  });

  it("two disjoint masks each project at their own position", () => {
    const s = Session.create(cfg);
    s.append({ type: "item/user", turnId: "t1", content: "one" } as never); // 2
    s.append({ type: "item/assistant", turnId: "t1", content: "two" } as never); // 3
    s.append({ type: "item/user", turnId: "t2", content: "keep1" } as never); // 4
    s.append({
      type: "item/assistant",
      turnId: "t2",
      content: "three",
    } as never); // 5
    s.append({ type: "item/user", turnId: "t3", content: "keep2" } as never); // 6
    s.append({
      type: "surface/replace",
      startSeq: 2,
      endSeq: 3,
      by: "prune",
      summary: "SUM-A",
    } as never);
    s.append({
      type: "surface/replace",
      startSeq: 5,
      endSeq: 5,
      by: "prune",
      summary: "SUM-B",
    } as never);

    const texts = s.deriveMessages().map((m) => String(m.content ?? ""));
    expect(texts).toEqual([
      "[此前对话的摘要]\nSUM-A",
      "keep1",
      "[此前对话的摘要]\nSUM-B",
      "keep2",
    ]);
  });
});
