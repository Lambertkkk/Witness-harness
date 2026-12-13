/** Unified-diff parsing shared by the Changes panel and diff statistics. */

export type DiffLineKind = "add" | "del" | "context" | "meta";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface ParsedDiff {
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const FILE_HEADER_RE = /^(diff --git|index |--- |\+\+\+ |new file|deleted file|old mode|new mode)/;

export function parseUnifiedDiff(patch: string): ParsedDiff {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let additions = 0;
  let deletions = 0;

  const rawLines = patch.split(/\r?\n/);
  // A trailing newline would otherwise become a phantom context
  // line consuming a line number at the end of the last hunk.
  if (rawLines.at(-1) === "") rawLines.pop();
  for (const raw of rawLines) {
    // A new file section resets hunk state. File headers are only
    // valid OUTSIDE hunks: inside a hunk, a deletion whose content
    // starts with "-- " arrives as "--- …" and an addition of "++…"
    // as "+++…" — treating those as headers swallowed real lines,
    // under-counted deletions, and shifted every later line number
    // (annotations are keyed by line number, so they landed wrong).
    if (raw.startsWith("diff --git")) {
      current = null;
      continue;
    }
    const m = HUNK_RE.exec(raw);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[3]);
      current = { header: raw, lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue;

    if (raw.startsWith("+")) {
      additions++;
      current.lines.push({ kind: "add", text: raw.slice(1), newNo: newNo++ });
    } else if (raw.startsWith("-")) {
      deletions++;
      current.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++ });
    } else if (raw.startsWith(" ") || raw === "") {
      current.lines.push({
        kind: "context",
        text: raw.slice(1),
        oldNo: oldNo++,
        newNo: newNo++,
      });
    } else if (raw.startsWith("\\")) {
      current.lines.push({ kind: "meta", text: raw });
    }
  }

  return { hunks, additions, deletions };
}

/** Flatten hunks into one row array for virtualized rendering. */
export interface FlatDiffRow {
  kind: DiffLineKind | "hunk";
  text: string;
  oldNo?: number;
  newNo?: number;
  /** 0-based index within its hunk, used to alternate backgrounds. */
  rowInHunk: number;
}

export function flattenDiff(parsed: ParsedDiff): FlatDiffRow[] {
  const rows: FlatDiffRow[] = [];
  for (const hunk of parsed.hunks) {
    rows.push({ kind: "hunk", text: hunk.header, rowInHunk: 0 });
    hunk.lines.forEach((line, i) => {
      rows.push({
        kind: line.kind,
        text: line.text,
        oldNo: line.oldNo,
        newNo: line.newNo,
        rowInHunk: i,
      });
    });
  }
  return rows;
}
