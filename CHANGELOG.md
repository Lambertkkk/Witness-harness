# Changelog

All notable architectural decisions and engineering iterations are documented in [`docs/design/`](docs/design/).

## [Unreleased]

### Transport auto-retry on disconnect
- Shared retry policy (`src/llm/retry.ts`): transient transport failures (ECONNRESET/DNS/TLS/socket — including the root cause hidden in `err.cause` under undici and the OpenAI SDK's connection errors) and HTTP 408/429/5xx retry the same request with a 1s→2s→4s→8s abortable backoff (≈30s across Trae's two SOLO functions); a server `Retry-After` can lengthen a wait, capped at the last step. 402/401/400-class rejections fail fast — retrying a balance/auth rejection cannot heal it.
- TraeAdapter now emits `onRetry` progress (previously only a server log line) and retries transient HTTP statuses on the same SOLO function; DeepSeekAdapter's wrapper recognizes cause-chain transport codes instead of only top-level `err.code`, and its backoff sleep is abortable. Retries still never replay a stream that already yielded chunks.
- Failure classification gained a `billing` kind for 402 (actionable "top up or switch model" advice) and recognizes network codes in `err.cause`/message text; the desktop maps `retry` events to a visible warn notice instead of a silent spinner.

### DeepSeek V4.1 Flash 1214 adaptation
- Per-model capability flags (`vision` / `computerUse`) in the server catalog and desktop mirror; `deepseek-flash` (the 1214 backend) is vision- and computer-use-capable, pre-1214 builds (V4-Pro, legacy chat/reasoner) are gated off.
- Direct-DeepSeek vision enabled end-to-end (desktop intake + server wire gating) instead of the previous blanket text-only degradation.
- Computer-use tools register only for capable models (unknown/plugin models stay permissive); approvals for mutating computer actions are scoped per foreground app (DSH-style), resolved lazily so read-only/full-access paths never spawn the probe.
- Model-keyed prompt section for 1214-class models: parallel independent calls, PTC (`run_script`) batching, long-horizon todo decomposition, screenshot-first computer-use grounding.
- `run_script` honors Full Access (no prompt for safe scripts; GUI-launcher scripts still confirm once like bash), and its always-allow scope is per-language for safe scripts, per-content-hash for dangerous ones.

### General sub-agent delegation (ADR 0050)
- DSH-style `subagent` tool: `spawn`/`fork` modes, foreground one-shot or background continuable runs, `send_message` / `interrupt_agent` / `list_agents`, depth capped by `HARNESS_SUBAGENT_MAX_DEPTH` (default 1). The read-only `explore` agent is unchanged.

### Desktop client
- Transcript windowing: only the most recent 80 nodes mount, anchored by node key, expanding upward in chunks (see `desktop/src/lib/transcriptWindow.ts`).
- Streaming SenseVoice dictation (AudioContext 16kHz chunks → in-process VAD segments, committed + provisional live text), QQ-style region screenshots with annotation/pin, and close-to-tray background mode with a Settings quit path.
- Inline terminal run cards for bash/run_script (on expand): command box, output preview, re-run in a real PTY, send result back into the conversation.
- Step-final text reconciliation (`text_final`/`reasoning_final`): the server sends authoritative per-step text so any delta lost in transit heals at step end instead of leaving permanent holes; seq-gap diagnostics on the client.
- Fixed `browserView.isDestroyed` crash that disabled every embedded-browser tool after the first call, and chunk-boundary UTF-8 corruption in server-output forwarding (now `StringDecoder`).

## [Unreleased] — Security Boundary Hardening (ADR 0040–0047)

### Trust boundaries (BREAKING)
- **Project `.env` is no longer trusted**: only presentation knobs are read from `<cwd>/.env`. `HARNESS_PERMISSION_MODE`, `HARNESS_BASE_URL`, `HARNESS_VERIFY_COMMAND` and friends must come from the CLI, user config or the harness install root.
- **`AGENTS.md` hooks are disabled by default**: `verify_command` / `post_edit_command` from project files now require `HARNESS_ALLOW_PROJECT_HOOKS=1` *and* interactive approval (`Config.verifySource` records provenance).
- **`baseURL` validation**: https required (loopback http allowed); private ranges, link-local and cloud-metadata addresses rejected. Custom model profiles no longer inherit the current provider's API key.
- **MCP tools are no longer auto-approved**: they require approval per call, are blocked in `read-only`, redact secrets in responses, fail fast on server exit, and are spawned without shell argument re-parsing.

### Command classification (ADR 0041)
- Single `&` and newlines are now command separators (`splitShellSegments`), closing the `read-only` escape `ls & rd /s /q ...`.
- `workspace-write` is deny-by-default: only the read-only allowlist runs unprompted; `node x.js`, `npx`, `npm run`, `certutil`, `mshta`, `rd` etc. now require confirmation.
- Windows no longer treats `'` as a quote, so `echo hi '>' out.txt` can no longer hide a redirect.
- `run_script` always asks; its `[a] always` scope is keyed by a hash of the script source instead of the language.

### Reliability
- Cancel is now end-to-end: Ctrl+C settles a pending approval prompt (previously deadlocked), per-call `AbortController`s stop in-flight tools, timeouts abort the tool itself, and `pathlock` no longer leaks abort listeners.
- Terminal raw mode is restored correctly on exit; `uncaughtException` no longer self-loops forever.
- Typed refusal guidance at an approval prompt is no longer swallowed (it used to become an implicit *accept*).
- `/undo` refuses to snapshot a truncated (>20k file) workspace instead of committing a partial tree that deleted user files; crash recovery never emits orphan `role:"tool"` messages; duplicate tool-call ids no longer collapse results.
- Secrets are redacted at one choke point for every tool result; PEM/AWS/GitHub/Google/JWT/connection-string formats are covered.
- Added token/cost ceilings (`HARNESS_MAX_RUN_TOKENS`, `HARNESS_MAX_RUN_COST_USD`), persisted usage events (survives `--resume`), and compaction no-progress protection.
- Width/wrap now use grapheme clusters, so ZWJ emoji and flags no longer break repaint geometry.
- **Bounded temp retention (ADR 0048)**: `.harness/spill/` and `.harness/scripts/` are swept oldest-first (200 files / 64 MiB / 7 days for spill; 50 files / 8 MiB / 1 hour for script temps). Sweeps run at startup, once per minute during a run, and on `/cleanup`.
- **MCP cancellation (ADR 0048)**: `tools/call` now takes the tool's `AbortSignal`; cancelling sends `notifications/cancelled` to the server and settles immediately instead of waiting out the 60s timeout. `disconnect()` also fails all pending requests.

## [0.2.0] - Open-Source Release Hardening

### Added
- **Interactive Onboarding & Multi-Provider Config** (`src/core/user-config.ts`): Guided API key & provider setup wizard on first interactive launch when no key is configured, supporting DeepSeek, LongCat, OpenAI, OpenRouter, SiliconFlow, Ollama, and custom OpenAI-compatible endpoints.
- **Custom Model Profiles**: `/config` wizard and `/model add <alias> <baseURL> <modelId> [apiKey]`, `/model rm <alias>`, persisted in `~/.witness-harness/config.json`.
- **Layer 3 LLM Compaction**: Real `prompt_tokens`-triggered structured summarization (`compactWithLLM`) and `/compact [focus]` command.
- **Read-Before-Edit & Staleness Guard**: Enforces reading before editing and rejects `edit_file` if disk `mtimeMs` changed externally.
- **Open-Source Packaging**: Added `LICENSE` (MIT), GitHub Actions CI workflow, and npm `files`/`bin` metadata.

### Security & Reliability Fixes
- Blocked direct model access to `.env`, private keys, and `.harness/shadow.git` in `confinePath` and filesystem traversal.
- Fixed `bash` classification in `read-only` mode (strict allow/deny) and `workspace-write` mode (ask on unquoted redirects, command substitutions, and subshells).
- Hardened `run_script` static danger scanner against dynamic `require`/`import` and `os.*` bypasses.
- Tracked workspace mutations from `bash` and `run_script` via `ShadowRepo.changedFiles()` so `verifyCommand` and `postEditCommand` gates are never bypassed.
- Fixed `ImageBlock` wire conversion to OpenAI `image_url` format.

## [0.1.0] - Core Harness Milestones (ADR 0001 - 0039)
- Event-sourced append-only JSONL session log with `deriveMessages()` projection and crash recovery.
- Source-order tool batching with `pathlock` RW queue and live mid-run steering.
- Shadow Git checkpoints for atomic `/undo` (conversation + disk).
- Dual-phase stream idle watchdog, failure classification, and `/retry`.
- Read-only `explore` sub-agent, `run_script` PTC, MCP stdio client, Markdown skills, and zero-flicker synchronized TUI.
