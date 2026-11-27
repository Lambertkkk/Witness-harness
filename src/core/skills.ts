/**
 * Skills system: load reusable prompt templates/instructions from markdown files.
 *
 * Skill file format (`.md` in skills directory):
 * ```
 * ---
 * name: my-skill
 * description: What this skill does
 * ---
 * Skill content injected into system prompt...
 * ```
 *
 * Load locations (in order):
 *   1. ~/.witness-harness/skills/   (global)
 *   2. <workspace>/.harness/skills/ (project-local)
 */
import {
  readdirSync,
  readFileSync,
  existsSync,
  statSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { join, basename, extname } from "node:path";
import { homedir } from "node:os";

export type Skill = {
  name: string;
  description: string;
  content: string;
  path: string;
  source: "global" | "local";
};

function parseFrontmatter(raw: string): {
  meta: Record<string, string>;
  content: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, content: raw };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const kv = line.match(/^(\w[\w-]*):\s*(.+)$/);
    if (kv) meta[kv[1]!] = kv[2]!.trim();
  }
  return { meta, content: match[2]!.trim() };
}

function getGlobalSkillsDir(): string {
  const base = process.env.HARNESS_HOME || join(homedir(), ".witness-harness");
  return join(base, "skills");
}

export class SkillRegistry {
  private skills = new Map<string, Skill>();

  constructor(private workspaceRoot: string) {}

  /** Scan both skill directories and load all .md files. */
  load(): Skill[] {
    this.skills.clear();
    const dirs = [
      {
        path: getGlobalSkillsDir(),
        source: "global" as const,
      },
      {
        path: join(this.workspaceRoot, ".harness", "skills"),
        source: "local" as const,
      },
    ];

    for (const { path, source } of dirs) {
      if (!existsSync(path)) continue;
      for (const f of readdirSync(path)) {
        if (extname(f) !== ".md") continue;
        const fullPath = join(path, f);
        try {
          const raw = readFileSync(fullPath, "utf8");
          const { meta, content } = parseFrontmatter(raw);
          const name = meta.name ?? basename(f, ".md");
          this.skills.set(name, {
            name,
            description: meta.description ?? "",
            content,
            path: fullPath,
            source,
          });
        } catch {
          /* skip malformed skill files */
        }
      }
    }
    return this.list();
  }

  list(): Skill[] {
    return [...this.skills.values()];
  }

  get(name: string): Skill | undefined {
    return this.skills.get(name);
  }

  /** Return skill content formatted for system prompt injection. */
  formatForPrompt(names: string[]): string {
    const parts: string[] = [];
    for (const name of names) {
      const skill = this.skills.get(name);
      if (skill) {
        parts.push(
          `### Skill: ${skill.name}\n${skill.description}\n\n${skill.content}`,
        );
      }
    }
    return parts.join("\n\n---\n\n");
  }

  /** Create a new skill file (workspace-local by default). */
  create(
    name: string,
    description: string,
    content: string,
    target: "global" | "local" = "local",
  ): string {
    // Validate skill name: used as filename, slash-able, and prompt heading.
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
      throw new Error(
        `非法 skill 名 "${name}"：只允许字母、数字、下划线、横杠（1-64 字符）`,
      );
    }
    const dir =
      target === "global"
        ? getGlobalSkillsDir()
        : join(this.workspaceRoot, ".harness", "skills");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${name}.md`);
    const body = `---\nname: ${name}\ndescription: ${description}\n---\n\n${content}\n`;
    writeFileSync(file, body, "utf8");
    this.load();
    return file;
  }
}
