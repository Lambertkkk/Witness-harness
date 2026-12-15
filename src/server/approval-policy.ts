import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ApprovalRule {
  /** Stable key: `<tool>:<scope>` when the tool declares a scope
   *  (bash program+subcommand, run_script language/content-hash,
   *  computer per-app, …), else `<tool>:*`. */
  key: string;
  name: string;
  family: string;
  addedAt: string;
}

/**
 * Derive the remembered-approval key for a tool call.
 *
 * The tool-declared `scope` wins when present: bash scopes by
 * program+subcommand (`git status` ≠ `git push`), run_script by
 * language for safe scripts and by content hash for dangerous ones,
 * computer actions by foreground app. The previous
 * reason-first-word key collapsed every bash command under
 * `bash:执行命令：git`, so one approved `git status` silently
 * auto-allowed `git push`/`reset --hard` forever. Scoped keys are
 * also the ONLY match for scoped calls — legacy wildcard rules
 * (`write_file:*`, old `bash:执行命令：…`) stop matching instead of
 * widening back into a blanket allow.
 */
export function approvalKey(
  name: string,
  reason: string,
  scope?: string,
): { key: string; family: string } {
  if (scope) return { key: `${name}:${scope}`, family: scope };
  if (name === "bash") {
    const first = reason.trim().split(/\s+/).filter(Boolean)[0] ?? "*";
    return { key: `bash:${first}`, family: first };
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
    return this.rules.has(approvalKey(name, reason, scope).key);
  }

  remember(name: string, reason: string, scope?: string): void {
    const { key, family } = approvalKey(name, reason, scope);
    if (this.rules.has(key)) return;
    this.rules.set(key, { key, name, family, addedAt: new Date().toISOString() });
    this.save();
  }

  revoke(key: string): boolean {
    const had = this.rules.delete(key);
    if (had) this.save();
    return had;
  }
}
