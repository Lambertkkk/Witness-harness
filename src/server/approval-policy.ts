import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Canonical key for a workspace in approval storage. Windows paths are
 * case-insensitive, and symlinks/junctions must not create a second
 * (unremembered or shared) rule bucket for the same directory.
 */
export function workspaceApprovalKey(workspaceRoot: string): string {
  let canonical = resolve(workspaceRoot);
  try {
    canonical = realpathSync.native(canonical);
  } catch {
    /* workspace may not exist yet */
  }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

/**
 * Persisted approval rules live per workspace under the user profile —
 * NEVER inside the workspace (a cloned repo could otherwise ship a
 * pre-filled rules file that auto-approves commands) and never shared
 * across unrelated projects.
 */
export function approvalPolicyFile(workspaceRoot: string): string {
  const key = workspaceApprovalKey(workspaceRoot);
  const id = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return join(homedir(), ".witness", "approvals", `${id}.json`);
}

export interface ApprovalRule {
  /** Stable key: `<tool>:<scope>` when the tool declares a scope
   *  (bash program+subcommand or full-command digest, run_script
   *  language+code+args hash, browser target URL hash, …), else `<tool>:*`. */
  key: string;
  name: string;
  family: string;
  addedAt: string;
  /** Original approval prompt text (full command / script preview), capped,
   *  so the settings UI can show what a remembered rule actually approved. */
  reason?: string;
}

/**
 * Derive the remembered-approval key for a tool call.
 *
 * The tool-declared `scope` wins when present and is ALWAYS bound to the
 * concrete operation: bash binds risky commands to a digest of the whole
 * command line (and only a simple, unquoted, flag-free single command may
 * use the program+subcommand family), run_script binds every script to
 * language+code+args hash, browser navigations bind the target URL hash,
 * MCP calls bind the argument hash. A remembered rule can therefore never
 * widen `git push` into `git push && calc.exe`.
 *
 * Unscoped bash calls deliberately get a unique digest-like key and are
 * rejected by `allows()`, so a caller that forgets the scope can never
 * fall back to a family-wide auto-allow. Legacy rules from the reason
 * first word (`bash:执行命令：git`) no longer match anything.
 */
export function approvalKey(
  name: string,
  reason: string,
  scope?: string,
): { key: string; family: string } {
  if (scope) return { key: `${name}:${scope}`, family: scope };
  if (name === "bash") {
    const digest = createHash("sha256").update(reason).digest("hex").slice(0, 16);
    return { key: `bash:unscoped:${digest}`, family: "*" };
  }
  return { key: `${name}:*`, family: "*" };
}

/**
 * Persisted "always allow" rules (accept_session decisions). One file per
 * workspace, shared by all live sessions in the server process. Cross-
 * provider/credential safety does not apply here — rules are plain text
 * tool+family keys, never secrets.
 */
export class ApprovalPolicy {
  private rules = new Map<string, ApprovalRule>();

  constructor(private file: string) {
    this.load();
  }

  private load(): void {
    try {
      if (!existsSync(this.file)) return;
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as {
        rules?: unknown;
      };
      if (!Array.isArray(parsed?.rules)) return;
      for (const raw of parsed.rules) {
        if (!raw || typeof raw !== "object") continue;
        const rule = raw as ApprovalRule;
        if (typeof rule.key === "string" && rule.key) this.rules.set(rule.key, rule);
      }
    } catch {
      /* corrupted rules file must never block approvals */
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(
        this.file,
        JSON.stringify({ version: 1, rules: this.list() }, null, 2) + "\n",
        "utf8",
      );
    } catch {
      /* persistence is best-effort; in-memory rules still apply this run */
    }
  }

  list(): ApprovalRule[] {
    return [...this.rules.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  allows(name: string, reason: string, scope?: string): boolean {
    // Bash is only ever auto-approved through an explicit per-command scope.
    if (name === "bash" && !scope) return false;
    return this.rules.has(approvalKey(name, reason, scope).key);
  }

  remember(name: string, reason: string, scope?: string): void {
    if (name === "bash" && !scope) return;
    const { key, family } = approvalKey(name, reason, scope);
    if (this.rules.has(key)) return;
    this.rules.set(key, {
      key,
      name,
      family,
      addedAt: new Date().toISOString(),
      ...(reason ? { reason: reason.slice(0, 4000) } : {}),
    });
    this.save();
  }

  revoke(key: string): boolean {
    const had = this.rules.delete(key);
    if (had) this.save();
    return had;
  }
}
