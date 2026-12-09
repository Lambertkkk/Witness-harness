import type { ApprovalDecision, FileAttachment, HarnessEvent } from "../types/harness";

/** What a UI→harness command looks like, independent of transport. */
export interface AdapterCommands {
  sendPrompt(text: string, attachments: FileAttachment[]): void;
  cancel(): void;
  decide(approvalId: string, decision: ApprovalDecision): void;
  refreshDiff(): void;
  /** Workspace file search for @-mentions; absent = no picker data. */
  searchFiles?(query: string): Promise<FileAttachment[]>;
  /** Workspace file list for the Files panel tree; absent = diff-only tree. */
  listFiles?(): Promise<string[]>;
  /** Current git branch of the workspace, or null outside a repo. */
  getGitBranch?(): Promise<string | null>;
  /** Switch the live session (real adapter only); the server replays its history. */
  resumeSession?(sessionId: string): void;
  terminalInput(terminalId: string, data: string): void;
  terminalResize(terminalId: string, cols: number, rows: number): void;
}

/**
 * A transport for harness events. The UI only talks to this interface, so mock
 * and real runs are indistinguishable above it.
 */
export interface HarnessAdapter extends AdapterCommands {
  readonly kind: "mock" | "real";
  /** Begin emitting. `emit` receives every event in order. */
  start(emit: (e: HarnessEvent) => void): void;
  stop(): void;
}
