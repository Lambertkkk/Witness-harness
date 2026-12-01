# Changelog

All notable architectural decisions and engineering iterations are documented in [`docs/design/`](docs/design/).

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
