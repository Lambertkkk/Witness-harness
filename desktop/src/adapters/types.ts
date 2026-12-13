import type {
  ApprovalDecision,
  FileAttachment,
  FileReadResult,
  HarnessEvent,
  McpListResult,
  PluginSummary,
  SkillSummary,
} from "../types/harness";
import type { ApprovalRule } from "../lib/models";

/** One full-text session search result (persisted logs on the server). */
export interface SessionSearchHit {
  sessionId: string;
  title: string;
  cwd: string;
  model: string;
  snippet: string;
  at: number;
}

/** What a UI→harness command looks like, independent of transport. */
export interface AdapterCommands {
  sendPrompt(
    text: string,
    attachments: FileAttachment[],
    opts?: { skills?: string[] },
  ): void;
  cancel(): void;
  /** Returns false when the approval is no longer pending server-side. */
  decide(approvalId: string, decision: ApprovalDecision): boolean;
  refreshDiff(): void;
  /** Workspace file search for @-mentions; absent = no picker data. */
  searchFiles?(query: string): Promise<FileAttachment[]>;
  /** Workspace file list for the Files panel tree; absent = diff-only tree. */
  listFiles?(cwd?: string): Promise<string[]>;
  /** Current git branch of the workspace, or null outside a repo. */
  getGitBranch?(cwd?: string): Promise<string | null>;
  /** Persisted always-allow approval rules (Settings management). */
  listApprovalRules?(): Promise<ApprovalRule[]>;
  revokeApprovalRule?(key: string): Promise<boolean>;
  /** Restart a PTY (default: most recent) with a chosen shell. */
  restartTerminal?(shell?: string, terminalId?: string): void;
  /** Create the first PTY if none exists (panel mount); resolves its id. */
  ensureTerminal?(): Promise<string | null>;
  /** Always create a new PTY tab; resolves its id (null on failure). */
  createTerminal?(shell?: string): Promise<string | null>;
  /** Close one PTY tab and forget it locally. */
  closeTerminal?(terminalId: string): void;
  /** Full-text search over persisted sessions; absent = title-only search. */
  searchSessions?(query: string): Promise<SessionSearchHit[]>;
  /** Start a fresh session (optionally in another workspace directory). */
  newSession?(cwd?: string): void;
  /** Discovered plugins (manifest scan); absent = panel shows empty state. */
  listPlugins?(): Promise<PluginSummary[]>;
  /** Enable/disable a plugin by name (persisted server-side). */
  setPluginEnabled?(name: string, enabled: boolean): Promise<boolean>;
  /** Discovered skills with enable state ($-mention picker source). */
  listSkills?(): Promise<SkillSummary[]>;
  /** Installed MCP servers across config sources; probe spawns to test. */
  listMcpServers?(probe: boolean, onlyName?: string): Promise<McpListResult>;
  /** Add/replace a server in the workspace .harness/mcp.json. */
  addMcpServer?(server: {
    name: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
  }): Promise<boolean>;
  /** Remove a server from the workspace config. */
  removeMcpServer?(name: string): Promise<boolean>;
  /** Explicitly trust a workspace's .harness/mcp.json commands. */
  trustMcpWorkspace?(cwd?: string): Promise<boolean>;
  /** Switch the live session (real adapter only); the server replays its history. */
  resumeSession?(sessionId: string): void;
  /** Load the next older page of the active session's history (scroll-up paging). */
  loadOlderHistory?(): Promise<boolean>;
  /** Persist an archive toggle server-side (thread/archive event). */
  archiveSession?(sessionId: string, archived: boolean): void;
  /** Persist a user rename server-side (thread/title event). */
  renameSession?(sessionId: string, title: string): void;
  /** Fork a session server-side; resolves the new session id (null on failure). */
  forkSession?(sessionId: string): Promise<string | null>;
  /** Confined workspace file read for the preview panel. */
  readFile?(path: string, cwd?: string): Promise<FileReadResult | undefined>;
  /** Confined workspace file write (preview editing). */
  writeFile?(path: string, cwd: string | undefined, content: string): Promise<boolean>;
  terminalInput(terminalId: string, data: string): void;
  terminalResize(terminalId: string, cols: number, rows: number): void;
  /** Tell the adapter which PTY tab is on screen (bash mirror target). */
  setActiveTerminal?(terminalId: string | null): void;
}

/**
 * A transport for harness events. The UI only talks to this interface; the
 * sole implementation is the real stdio adapter (mock mode was removed).
 */
export interface HarnessAdapter extends AdapterCommands {
  readonly kind: "real";
  /** Begin emitting. `emit` receives every event in order. */
  start(emit: (e: HarnessEvent) => void): void;
  stop(): void;
}
