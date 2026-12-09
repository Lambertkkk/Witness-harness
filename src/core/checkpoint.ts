/**
 * ADR 0013 — Shadow Git checkpointing for `/undo`.
 *
 * The event log records what the model SAID; it does not record what the
 * WORKSPACE looked like. Rolling back only the conversation would leave the
 * disk still modified by turns 9..14 — the "context/workspace desync" the
 * review correctly flagged. So each turn boundary also snapshots the whole
 * workspace into an isolated bare git repo under `.harness/shadow.git`.
 *
 * Design choices (user-confirmed):
 *  - Independent GIT_DIR / GIT_WORK_TREE: never touches the user's real .git,
 *    and creates NO .git inside the workspace.
 *  - `commit-tree` (not `write-tree`): gives a real commit so `reset --hard`
 *    handles BOTH content restore AND deletion of newly added files. A bare
 *    `read-tree + checkout-index` was probed and does NOT delete added files.
 *  - Full baseline: on first use, everything already in the workspace is
 *    snapshotted, so a rollback can never destroy pre-existing user files.
 *  - node_modules / .harness / .git / common build dirs are excluded.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Event, Seq, TurnId } from "./types.js";
import { asSeq } from "./types.js";
import type { Session } from "./session.js";

/** Directories never snapshotted. Keeps the shadow repo small and fast. */
const EXCLUDES = [
  "node_modules",
  ".git",
  ".harness",
  "dist",
  "build",
  "coverage",
  ".pnpm-store",
  ".next",
  ".turbo",
  "target",
  "__pycache__",
  ".venv",
  "venv",
];

function isExcluded(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  return parts.some((p) => EXCLUDES.includes(p));
}

/**
 * Collect all snapshot-able files under root as relative POSIX paths.
 *
 * ADR 0029: asynchronous, and capped. The synchronous `readdirSync` recursion
 * blocked the event loop for a whole second on large monorepos, and this runs at
 * every turn/start — so the TUI stuttered on every single turn. `readdir` yields
 * between directories, and MAX_SNAPSHOT_FILES stops a runaway tree (node_modules
 * that slipped past EXCLUDES, generated output) from stalling the snapshot.
 */
export const MAX_SNAPSHOT_FILES = 20_000;

export type WorkspaceFileList = { files: string[]; truncated: boolean };

/** Backwards-compatible wrapper used by callers that only need paths. */
export async function listWorkspaceFiles(root: string): Promise<string[]> {
  return (await listWorkspaceFilesDetailed(root)).files;
}

export async function listWorkspaceFilesDetailed(
  root: string,
): Promise<WorkspaceFileList> {
  const out: string[] = [];
  let truncated = false;
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= MAX_SNAPSHOT_FILES) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_SNAPSHOT_FILES) {
        truncated = true;
        return;
      }
      const full = join(dir, e.name);
      const rel = relative(root, full);
      if (isExcluded(rel)) continue;
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) out.push(rel.split(sep).join("/"));
    }
  };
  await walk(root);
  return { files: out, truncated };
}

export class ShadowRepo {
  readonly gitDir: string;
  private ready = false;
  private available = true;

  constructor(private workspaceRoot: string) {
    this.gitDir = join(workspaceRoot, ".harness", "shadow.git");
  }

  get isAvailable(): boolean {
    return this.available;
  }

  private git(
    args: string[],
    input?: string,
  ): { ok: boolean; out: string; err: string } {
    const r = spawnSync(
      "git",
      [
        `--git-dir=${this.gitDir}`,
        `--work-tree=${this.workspaceRoot}`,
        ...args,
      ],
      {
        encoding: "utf8",
        input,
        windowsHide: true,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
      },
    );
    if (r.error) {
      this.available = false;
      return { ok: false, out: "", err: String(r.error) };
    }
    return {
      ok: r.status === 0,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  }

  /** Lazily init the bare repo + a .gitignore of excluded paths. */
  private ensure(): boolean {
    if (this.ready) return this.available;
    // ADR 0043: only mark ready on SUCCESS. A transient git/PATH failure used
    // to disable /undo for the whole process with no retry and no notice.
    if (!existsSync(join(this.workspaceRoot, ".harness")))
      mkdirSync(join(this.workspaceRoot, ".harness"), { recursive: true });

    if (!existsSync(this.gitDir)) {
      const init = spawnSync("git", ["init", "--bare", "-q", this.gitDir], {
        encoding: "utf8",
        windowsHide: true,
      });
      if (init.status !== 0) {
        this.available = false;
        return false;
      }
      // Excludes are enforced at the index level (we only `git add` the files
      // we deliberately listed), so no .gitignore file is needed on disk.
      this.git(["config", "core.autocrlf", "false"]);
      this.git(["config", "user.name", "witness-harness"]);
      this.git(["config", "user.email", "witness@local"]);
      this.git(["symbolic-ref", "HEAD", "refs/heads/main"]);
    }
    if (this.available) this.ready = true;
    return this.available;
  }

  /**
   * Snapshot the CURRENT workspace. Returns a commit hash, or null on failure.
   * Called at each turn/start; the hash is stored in the event log.
   *
   * ADR 0029: async because the file scan now yields to the event loop.
   */
  async snapshot(label: string): Promise<string | null> {
    if (!this.ensure()) return null;
    const { files, truncated } = await listWorkspaceFilesDetailed(this.workspaceRoot);
    // ADR 0043: NEVER commit a partial tree. /undo would delete every file
    // absent from the truncated snapshot — silent user-data loss.
    if (truncated) {
      this.available = false;
      throw new Error(
        `工作区超过 ${MAX_SNAPSHOT_FILES} 个文件，无法安全快照；/undo 已禁用。请缩小工作区或清理生成物。`,
      );
    }

    // Reset the index, then stage exactly the files we allow. Using --pathspec-
    // from-file avoids command-length limits on large workspaces.
    this.git(["read-tree", "--empty"]);
    if (files.length) {
      const pathspec = files.map((f) => `${f}\0`).join("");
      const r = spawnSync(
        "git",
        [
          `--git-dir=${this.gitDir}`,
          `--work-tree=${this.workspaceRoot}`,
          "add",
          "-A",
          "--pathspec-from-file=-",
          "--pathspec-file-nul",
        ],
        {
          encoding: "utf8",
          input: pathspec,
          windowsHide: true,
          env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
        },
      );
      if (r.status !== 0) return null;
    }
    const tree = this.git(["write-tree"]);
    if (!tree.ok || !tree.out) return null;
    const parent = this.git(["rev-parse", "--verify", "HEAD"]);
    const commit = this.git([
      "commit-tree",
      tree.out,
      ...(parent.ok ? ["-p", parent.out] : []),
      "-m",
      label,
    ]);
    if (!commit.ok || !commit.out) return null;
    this.git(["update-ref", "refs/heads/main", commit.out]);
    return commit.out;
  }

  /** Return HEAD commit hash or null if no commits yet or git error. */
  headCommit(): string | null {
    if (!this.ensure()) return null;
    const r = this.git(["rev-parse", "--verify", "HEAD"]);
    return r.ok && r.out ? r.out : null;
  }

  /** Restore the workspace to a given commit. Returns false on git failure. */
  restore(commit: string): boolean {
    if (!this.ensure()) return false;
    // Reset the index to the target tree...
    const read = this.git(["read-tree", "--reset", "-u", commit]);
    if (!read.ok) return false;
    // ...and hard-reset tracked files. `reset --hard` also deletes files that
    // were added AFTER the target commit (verified: checkout-index alone does not).
    const reset = this.git(["reset", "--hard", commit]);
    return reset.ok;
  }

  /** Return workspace paths modified/untracked relative to shadow HEAD. */
  changedFiles(): string[] {
    if (!this.available || !existsSync(this.gitDir)) return [];
    const r = this.git(["status", "--porcelain"]);
    if (!r.ok || !r.out) return [];
    return r.out
      .split(/\r?\n/)
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
  }

  /** Human-readable file count for the checkpoint banner. */
  async fileCount(): Promise<number> {
    return (await listWorkspaceFiles(this.workspaceRoot)).length;
  }
}

/** Write a tiny marker so users can tell the shadow repo is harness-managed. */
export function writeShadowMarker(workspaceRoot: string): void {
  const dir = join(workspaceRoot, ".harness");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const marker = join(dir, "SHADOW-README.txt");
  if (!existsSync(marker))
    writeFileSync(
      marker,
      "shadow.git is a harness-managed snapshot repo for /undo.\n" +
        "It is NOT your project's git repo and can be deleted safely (you lose undo history).\n",
      "utf8",
    );
}

export type UndoResult =
  | { ok: true; toTurnId: TurnId; commit: string; atSeq: number; files: number }
  | {
      ok: false;
      reason: "no-checkpoint" | "git-unavailable" | "restore-failed";
    };

/**
 * Undo the most recent turn, keeping the CONVERSATION and the WORKSPACE in sync.
 *
 *  - Conversation: append a `thread/rollback` hiding everything after `atSeq`
 *    (append-only log is preserved; deriveMessages() applies the cutoff).
 *  - Workspace: git reset --hard to the commit captured at that turn's start.
 *
 * Repeated calls walk further back, because deriveMessages' active rollback
 * cutoff also limits which checkpoints are considered "still visible".
 */
export async function undoLastTurn(
  session: Session,
  repo: ShadowRepo,
): Promise<UndoResult> {
  if (!repo.isAvailable) return { ok: false, reason: "git-unavailable" };

  const events = session.all as readonly Event[];
  // Only checkpoints from the CURRENTLY VISIBLE history are candidates.
  const rollbacks = events.filter(
    (e): e is Extract<Event, { type: "thread/rollback" }> =>
      e.type === "thread/rollback",
  );
  const cutoff = rollbacks.length
    ? (rollbacks[rollbacks.length - 1]!.atSeq as number)
    : Number.POSITIVE_INFINITY;

  const turns = events.filter(
    (e): e is Extract<Event, { type: "turn/start" }> =>
      e.type === "turn/start" &&
      (e.seq as number) <= cutoff,
  );
  if (!turns.length) return { ok: false, reason: "no-checkpoint" };

  const target = turns[turns.length - 1]!;
  const atSeq = (target.seq as number) - 1;

  // ADR 0035: Checkpoint may be on turn/start (legacy) or turn/checkpoint (lazy CoW).
  const turnCheckpoint = events.find(
    (e): e is Extract<Event, { type: "turn/checkpoint" }> =>
      e.type === "turn/checkpoint" &&
      e.turnId === target.turnId &&
      (e.seq as number) <= cutoff,
  );
  const commit = target.workspaceCommit ?? turnCheckpoint?.workspaceCommit;

  const effectiveCommit = commit ?? repo.headCommit() ?? "clean";

  // ADR 0043: append the rollback FIRST so a disk-restore failure cannot leave
  // the conversation hidden while the files stay modified. On restore failure
  // we append a compensating event that restores visibility, and report it.
  const marker = session.append({
    type: "thread/rollback",
    atSeq: atSeq as Seq,
    toTurnId: target.turnId,
    workspaceCommit: effectiveCommit,
  } as Omit<Event, "seq"> as Event);

  if (commit && !repo.restore(commit)) {
    // Restore the PREVIOUS visibility cutoff so the conversation is not
    // hidden while the disk still holds the changes.
    session.append({
      type: "thread/rollback",
      atSeq: Number.isFinite(cutoff) ? asSeq(cutoff) : asSeq(marker.seq as number),
      toTurnId: target.turnId,
      workspaceCommit: "RESTORE_FAILED",
    } as Omit<Event, "seq"> as Event);
    return { ok: false, reason: "restore-failed" };
  }

  return {
    ok: true,
    toTurnId: target.turnId,
    commit: effectiveCommit,
    atSeq,
    files: await repo.fileCount(),
  };
}
