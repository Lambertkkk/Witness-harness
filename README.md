# witness-harness

English | [简体中文](README_ZH.md)

A deterministic, zero-framework terminal Coding Agent harness built from scratch in TypeScript and Node.js.

`witness-harness` treats the LLM as a non-deterministic planner inside a deterministic runtime: append-only event sourcing, path-locked concurrent tool execution, layered context governance, workspace sandboxing, and atomic shadow-Git rollback.

## Key Features

- **Event-Sourced State Machine**: Append-only JSONL session logs with `deriveMessages()` projection, crash recovery (`TOOL_OUTCOME_UNKNOWN`), offline replay, and `--resume`.
- **Causality-Preserving Concurrency**: Executes tool batches in model source order, batching consecutive parallel tools with per-path RW locks (`pathlock`) and directory-ancestor overlap detection.
- **3-Layer Context Engineering**: Large-output disk spilling, head/tail error pruning, and `prompt_tokens`-triggered LLM structured summarization (`/compact`), plus a read-only `explore` sub-agent and TS/JS symbol map.
- **Workspace Sandbox & HITL**: Symlink-safe path confinement, `.env`/private-key protection, quote-aware command classification, credential-stripped child environments, and interactive `[y] yes / [n] no / [a] always / [c] cancel` approvals.
- **Atomic `/undo` Rollback**: Isolated bare shadow-Git repository (`.harness/shadow.git`) snapshots workspace state lazily on first write, rolling back both conversation and disk together.
- **Multi-Provider & MCP**: Built-in support for DeepSeek, LongCat, OpenAI, OpenRouter, SiliconFlow, Ollama, and custom OpenAI-compatible endpoints, plus stdio MCP servers and Markdown skills.
- **Zero-Flicker TUI**: Synchronized terminal output (`\x1b[?2026h/l`), auto-folding reasoning blocks (`Ctrl+R` to expand), live mid-run steering, and offline `--demo` mode.

## Quick Start

### 1. Install

```bash
git clone https://github.com/Lambertkkk/Witness-harness.git
cd Witness-harness
pnpm install
```

### 2. Run (Interactive Onboarding)

Start directly—if no API key is configured, an interactive setup wizard will guide you through selecting a provider and saving your API key:

```bash
pnpm dev
```

Or preview the TUI offline without an API key:

```bash
pnpm dev --demo
```

### 3. Headless & CLI Usage

```bash
pnpm dev "Add a --version flag"               # One-shot interactive task
pnpm dev --print "Explain src/core/loop.ts"    # Plain text output
pnpm dev --json "List TypeScript files"        # JSONL event stream
pnpm dev --provider deepseek "Refactor auth"   # Override provider
pnpm dev --sessions                            # List saved sessions
pnpm dev --resume <id> "Continue the task"     # Resume a session
```

## Slash Commands

| Command | Description |
|---|---|
| `/model [id\|alias]` | Switch model or custom profile |
| `/model add <alias> <baseURL> <modelId> [apiKey]` | Add a custom OpenAI-compatible endpoint |
| `/models` | Discover models from the active endpoint (`GET /models`) |
| `/config` | Re-run the API key & provider setup wizard |
| `/think [on\|off\|auto]` | Toggle or set adaptive thinking mode |
| `/sandbox [on\|off\|ro]` | Switch between `workspace-write`, `danger-full-access`, and `read-only` |
| `/compact [focus]` | Summarize earlier conversation history |
| `/undo` | Roll back both conversation and workspace files to the previous turn || `/retry` | Re-run the last failed prompt |
| `/skill` / `/mcp` | Inspect or toggle Markdown skills and MCP servers |
| `/status` / `/help` | Show token usage, context size, and command reference |

Full command list (including `/sessions`, `/new`, `/memory`, `/fold`, `/cleanup`, `/full-access`) is available via `/help` in the app.

### Security defaults (v0.2+)

- Commands discovered in a repository's `AGENTS.md` (`verify_command` / `post_edit_command`) are **disabled by default**. Set `HARNESS_ALLOW_PROJECT_HOOKS=1` and confirm the prompt to enable them.
- The workspace `.env` can only set presentation knobs; sandbox mode, API key and endpoint must come from the CLI, user config or the harness install root `.env`.
- Unknown shell commands in `workspace-write` mode now require confirmation; `read-only` remains a strict allowlist.
- MCP tools always require approval and are blocked in `read-only` mode.
- Custom endpoints must use HTTPS (loopback HTTP is allowed) and **do not inherit** the current provider's API key.

## Architecture

```text
src/
  core/
    types.ts          Core contracts (Events, Messages, Tools, Config)
    config.ts         Env + user-config loader & provider presets
    user-config.ts    Persistent ~/.witness-harness/config.json & .env helpers
    session.ts        Append-only JSONL log & deriveMessages() projection
    loop.ts           AgentLoop: ReAct turns, steering queues, RW path batching
    compression.ts    3-layer compaction (spill, prune, LLM summary) & loop detector
    checkpoint.ts     Lazy CoW shadow-Git snapshots & atomic /undo
    pathlock.ts       Cross-call RW lock queue with ancestor overlap & abort cleanup
    subagent.ts       Read-only explore sub-agent for isolated codebase search
    verification.ts   Post-edit diagnostics & stop-hook verification gate
    mcp.ts            JSON-RPC 2.0 stdio MCP client
    skills.ts         Global & project Markdown skill registry
    symbols.ts        Lightweight TS/JS exported symbol map
  llm/
    deepseek.ts       Streaming OpenAI-compatible adapter & reasoning round-trip
    stream-watchdog.ts Dual-phase stream idle timeout watchdog
  tools/
    filesystem.ts     read_file (with staleness), write_file, edit_file, glob, grep, list_dir
    bash.ts           Quote-aware command classifier, WSL2/Win32 process-tree execution
    runscript.ts      Programmatic Tool Calling (Node.js / Python) with danger scan
    env.ts            Child-process credential deny-list & streaming secret redaction
    helpers.ts        Symlink-safe confinePath & sensitive file blocking
  ui/                 Synchronized terminal painter, completion, and theme
  cli.ts              CLI entry point, onboarding wizard, and interactive REPL
```

## Development

```bash
pnpm run check   # TypeScript type-check (tsc --noEmit)
pnpm run build   # Compile to dist/
pnpm test        # Run Vitest suite
```

## License

[MIT](LICENSE)
