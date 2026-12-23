# Witness

[English](README.md) | [简体中文](README_ZH.md)

[![CI](https://github.com/Lambertkkk/Witness-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/Lambertkkk/Witness-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Witness is a coding-agent harness with two faces: a deterministic TypeScript agent core you can drive from the terminal, and a Windows desktop client built on it.** The LLM is treated as a non-deterministic planner inside a deterministic runtime — append-only event sourcing, path-locked concurrent tool execution, layered context governance, workspace sandboxing, scoped human approvals, and atomic shadow-Git rollback — so long autonomous runs stay inspectable, resumable, and safe to interrupt.

It is adapted end-to-end for **DeepSeek V4.1 Flash 1214** (the current `deepseek-flash` backend): parallel tool calls, long-horizon tasks, trained computer use, and official vision support are all wired into the harness rather than bolted on.

## Highlights

- **Event-sourced sessions** — every turn is an append-only JSONL log; messages are a pure projection. Resume, fork, replay, and crash recovery (`TOOL_OUTCOME_UNKNOWN`) come from the log itself, not from side state.
- **Causality-preserving concurrency** — tool batches execute in model order, with consecutive independent calls running in parallel under per-path read/write locks and ancestor-overlap detection. Independent calls never corrupt each other; dependent ones never race.
- **DeepSeek 1214 adaptation** — per-model capability flags (vision, computer use, context window) drive tool registration, image gating, and prompt tuning; a model-specific prompt section steers parallel calls, PTC batching, and long-horizon decomposition.
- **Computer use & embedded browser** — screenshot-grounded mouse/keyboard tools with coordinate mapping across display scaling, per-app approval scopes, plus a background embedded browser the model can navigate, snapshot, and script without stealing focus.
- **General sub-agents (ADR 0050)** — DSH-style delegation: `spawn` a fresh agent or `fork` the current conversation, foreground one-shot or background continuable, with `send_message` / `interrupt_agent` / `list_agents`; depth-capped by config.
- **Layered context engineering** — large tool outputs spill to disk, failed outputs prune head/tail, and real `prompt_tokens` trigger LLM structured compaction (`/compact`) that preserves project conventions across the fold.
- **Scoped approvals & sandbox tiers** — `始终允许` remembers by *scope*, not by tool name: bash by program+subcommand, scripts by language (safe) or content hash (dangerous), computer actions by foreground app, MCP by server/tool. Three sandbox tiers (workspace / trusted-read / off); credential files are blocked in every tier, including Full Access.
- **Atomic `/undo`** — an isolated bare shadow-Git repo (`.harness/shadow.git`) snapshots the workspace at turn boundaries, so undo rolls back conversation and disk together — files created after the checkpoint are deleted, pre-existing files are never touched.
- **Prefix-cache friendly by construction** — tool definitions and skill catalogs are sorted by name, volatile environment data goes last in the system prompt, and cache-hit tokens from the API are surfaced in the UI. Long sessions routinely run at 85%+ cache hit on cache-reporting routes.
- **Desktop client** — Electron + React: windowed transcript rendering (80-node anchored window), real PTY terminals (bottom bar or right dock, inline run cards with send-result-back), streaming SenseVoice dictation, QQ-style region screenshots, system-tray background mode, and an 8-theme design-token system (generated CSS, lint-enforced).
- **Android remote companion** — optional add-on in [`witness-remote/`](witness-remote/README.md): continue the same Witness session from Android over a device-token-protected Tailscale Funnel, with a dedicated **Remote connection** page in both desktop and mobile clients.

## Quick start

### Desktop app (from source)

```powershell
git clone https://github.com/Lambertkkk/Witness-harness.git
cd Witness-harness
pnpm install            # harness server (CLI/TUI + stdio server)
cd desktop
pnpm install            # Electron client
pnpm dev:electron       # Vite + Electron; spawns the sibling server automatically
```

Configure a provider and API key in **Settings → 模型与供应商** (or set keys in the environment — see Providers). The server is spawned by the Electron main process over stdio JSON-RPC; no separate server process to manage.

To build the distributable Windows installer instead:

```powershell
cd desktop
pnpm run dist:win       # icon + renderer build + server staging + NSIS
```

See [`desktop/PACKAGING.md`](desktop/PACKAGING.md) for the packaging layout (bundled server, `node-pty` and sherpa runtime as extraResources, voice models downloaded on first use).

### Terminal / headless harness

```bash
pnpm install
pnpm dev                 # interactive TUI (first run: setup wizard if no key is configured)
pnpm dev --demo          # offline TUI preview, no API key needed
pnpm dev "Add a --version flag"                 # one-shot interactive task
pnpm dev --print "Explain src/core/loop.ts"    # plain text output
pnpm dev --json "List TypeScript files"         # JSONL event stream
pnpm dev --provider deepseek "Refactor auth"    # override provider
pnpm dev --sessions                             # list saved sessions
pnpm dev --resume <id> "Continue the task"      # resume a session
```

## Providers & models

Built-in presets: **DeepSeek** (default; `deepseek-flash` wire id serves the V4.1-Flash-1214 backend, vision + computer use enabled), **LongCat**, **OpenAI**, **OpenRouter**, **SiliconFlow**, **Ollama**, and arbitrary OpenAI-compatible endpoints (custom profiles persist in `~/.witness-harness/config.json`). Unknown/custom model ids are passed to the wire verbatim, and `GET /models` discovery seeds the picker when available.

Desktop-only extras, deliberately **local-only** (never packaged, never pushed): provider plugins under `~/.witness/plugins/` or `<workspace>/.harness/plugins/` can reuse a local Trae/WorkBuddy login instead of an API key, and Markdown skills (including an optional PPT Master skill) load from the same locations. See [`desktop/PLUGINS.md`](desktop/PLUGINS.md).

API keys: server-side keys come from the environment (`DEEPSEEK_API_KEY`, `LONGCAT_API_KEY`, `OPENAI_API_KEY`, …); keys typed into the desktop UI are encrypted at rest via the OS keychain (Electron `safeStorage`) — if encryption is unavailable, the key is **not** stored in plaintext.

For 1214 specifically: the direct DeepSeek API (`https://api.deepseek.com`, model `deepseek-flash`) is the guaranteed-1214 route with official vision support. Gateway routes (WorkBuddy/Trae plugins) serve whatever build the gateway currently routes — capability flags in the catalog degrade gracefully (`vision`/`computerUse` unknown ⇒ pass-through).

## Security model

Approval is scope-based end to end — a remembered “always allow” only ever covers what its scope names:

| Surface | Scope |
|---|---|
| bash | simple single commands use `program subcommand` for package managers/VCS; compound, quoted, flagged or generic commands bind to a digest of the whole normalized command (`cmd:<hash>`) |
| run_script | language + code + argument hash for every script |
| computer_* | foreground app (`click:wechat.exe`); helper script lives in userData and is hash-verified before each run |
| browser eval / navigate | script hash / full target URL digest (`navigate:file:<hash>`, `navigate:private:<hash>`) |
| MCP | `server/tool` |
| verification | exact command string |

“Always allow” rules are stored per canonical workspace under `~/.witness/approvals/<workspace-hash>.json` — never inside the repository and never shared across projects — and each rule records the original prompt so the settings UI can show what was actually approved. Legacy global `approval-rules.json` files are ignored.

Plus: deny-by-default command classification in workspace-write, strict read-only allowlist, symlink-safe path confinement (`realpath` fences), credential-stripped child environments, secret redaction on every tool result, a main-process network fence for the embedded browser (private/loopback/link-local ranges, IPv6-mapped/6to4/Teredo forms, DNS rebinding and redirects), workspace `.harness/mcp.json` is untrusted unless you explicitly trust the workspace, Electron IPC sender validation on every channel, sandboxed renderers with a production CSP, and a frameless tray app that keeps the server alive in the background only until you quit it. Full Access lifts prompts for most surfaces but never permits credential files.

**`workspace-write` is not an OS sandbox.** File tools are path-confined, but `bash`, `run_script` and `computer_*` run with your user privileges. For a real isolation boundary, opt in with `HARNESS_SANDBOX=wsl2` (falls back to the host when WSL2 is unavailable). See [`AUDIT-2026-12-14.md`](AUDIT-2026-12-14.md) for the original full-codebase audit and its residual-risk list.

## Architecture

```mermaid
flowchart LR
  UI[Desktop UI<br/>React + reducer] --> RA[RealAdapter<br/>transport · assembly]
  RA -->|stdio JSON-RPC · NDJSON| SRV[Witness server<br/>acp-adapter · LiveSession]
  SRV --> LOOP[AgentLoop<br/>stream · tools · retry · verify]
  LOOP --> SES[Session<br/>append-only JSONL]
  LOOP --> TOOLS[Tools<br/>fs · bash · run_script · browser · computer · MCP]
  LOOP --> LLM[LLM adapters<br/>DeepSeek · Trae · WorkBuddy]
  LOOP --> CK[Shadow-Git<br/>checkpoints]
  CLI[TUI / CLI<br/>src/cli.ts] --> LOOP
```

```text
src/                          # harness server + CLI/TUI
  core/
    types.ts                  events, messages, tools, config contracts
    config.ts                 provider presets, profile resolution
    models.ts                 built-in catalog + capability flags + discovery
    session.ts                append-only JSONL log, deriveMessages() projection
    loop.ts                   AgentLoop: ReAct turns, steering, path-locked batches
    compression.ts            spill / prune / LLM compaction tiers
    checkpoint.ts             shadow-Git snapshots & atomic /undo
    pathlock.ts               per-path RW lock queue with ancestor detection
    subagent.ts               explore sub-agent + general delegation (ADR 0050)
    verification.ts           post-edit diagnostics & verification gate
    prompt.ts                 ordered, cache-stable system prompt sections
    mcp.ts / skills.ts        stdio MCP client · Markdown skill registry
  llm/                        DeepSeek / Trae / WorkBuddy streaming adapters
  tools/                      filesystem, bash, run_script (PTC), browser,
                              computer use, web, todo, subagent delegation
  server/                     stdio JSON-RPC server, approvals, terminals,
                              diff service, plugin/skill extensions
  cli.ts                      TUI, onboarding wizard, REPL, --server entry
desktop/                      # Electron client (see desktop/README.md)
  electron/                   main process: window/tray, browser view,
                              screenshot overlay, SenseVoice worker
  src/                        React UI: conversation, terminals, settings,
                              design-token system (generated CSS)
docs/design/                  ADR archive (0001–0050)
```

## Slash commands (TUI/CLI)

| Command | Description |
|---|---|
| `/model [id\|alias]` | Switch model or custom profile |
| `/model add <alias> <baseURL> <modelId> [apiKey]` | Add a custom OpenAI-compatible endpoint |
| `/models` | Discover models from the active endpoint (`GET /models`) |
| `/config` | Re-run the API key & provider setup wizard |
| `/think [on\|off\|auto]` | Toggle or set adaptive thinking mode |
| `/sandbox [on\|off\|ro]` | Switch between `workspace-write`, `danger-full-access`, and `read-only` |
| `/compact [focus]` | Summarize earlier conversation history |
| `/undo` | Roll back both conversation and workspace files to the previous turn |
| `/retry` | Re-run the last failed prompt |
| `/skill` / `/mcp` | Inspect or toggle Markdown skills and MCP servers |
| `/status` / `/help` | Show token usage, context size, and the full command reference |

Security defaults: project `AGENTS.md` hooks (`verify_command` / `post_edit_command`) are disabled unless `HARNESS_ALLOW_PROJECT_HOOKS=1` is set; workspace `.env` can only set presentation knobs (sandbox mode, API key and endpoint must come from CLI flags, user config, or the install-root `.env`); unknown shell commands require confirmation in workspace-write; custom endpoints must use HTTPS (loopback HTTP allowed) and never inherit another provider's key.

## Development

```bash
# server
pnpm run check     # tsc --noEmit
pnpm test          # server Vitest suite
pnpm run build     # compile to dist/

# desktop
cd desktop
pnpm test                          # reducer / markdown / store regressions
pnpm run check:ui                  # design-token lint (literals fail the build)
pnpm run tokens                    # regenerate src/styles/tokens.css
pnpm run dist:win                  # Windows installer (after pnpm install)
```

Design decisions live in [`docs/design/`](docs/design/) as ADRs. The eval runner (`scripts/eval.ts`) drives seed cases against a live model for regression checks.

### Project state

Active development. The harness core, desktop client, computer use, embedded browser, voice dictation, screenshots, tray mode, and 1214 capability adaptation are implemented and tested; packaging is unsigned (SmartScreen may warn) and updates are manual copies of `release/win-unpacked` (see PACKAGING). Known residuals are tracked in [`AUDIT-2026-12-14.md`](AUDIT-2026-12-14.md).

## License

[MIT](LICENSE)
