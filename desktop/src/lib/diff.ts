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
// Combined (merge) diff: "@@@ -a,b -c,d +e,f @@@@" — two or more
// parent ranges followed by the result range.
const COMBINED_HUNK_RE = /^@{3,} ((?:-\d+(?:,\d+)? ?)+)\+(\d+)(?:,(\d+))? @{3,}/;

export function parseUnifiedDiff(patch: string): ParsedDiff {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let additions = 0;
  let deletions = 0;
  // Lines remaining in the current hunk per its @@ header counts.
  // Used ONLY to recognize a following "--- " file header as a new
  // file section; content lines are never dropped when counts run
  // out early (malformed headers exist in the wild).
  let remainingOld = 0;
  let remainingNew = 0;
  // Combined-diff state: number of leading sign columns per line.
  let combinedCols = 0;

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
    // Multi-file patches without "diff --git" lines are recognized
    // by a "--- " header arriving after the previous hunk's counts
    // are exhausted.
    if (raw.startsWith("diff --git")) {
      current = null;
      combinedCols = 0;
      continue;
    }
    if (
      current &&
      remainingOld <= 0 &&
      remainingNew <= 0 &&
      combinedCols === 0 &&
      /^--- /.test(raw)
    ) {
      current = null;
      continue;
    }
    const cm = COMBINED_HUNK_RE.exec(raw);
    if (cm) {
      const parents = [...cm[1]!.matchAll(/-(\d+)(?:,(\d+))?/g)];
      combinedCols = parents.length;
      oldNo = Number(parents[0]![1]);
      remainingOld = Number(parents[0]![2] ?? 1);
      newNo = Number(cm[2]);
      remainingNew = Number(cm[3] ?? 1);
      current = { header: raw, lines: [] };
      hunks.push(current);
      continue;
    }
    const m = HUNK_RE.exec(raw);
    if (m) {
      combinedCols = 0;
      oldNo = Number(m[1]);
      remainingOld = Number(m[2] ?? 1);
      newNo = Number(m[3]);
      remainingNew = Number(m[4] ?? 1);
      current = { header: raw, lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue;

    if (combinedCols > 0) {
      // Combined line: `combinedCols` sign chars (+/-/space) then text.
      const prefix = raw.slice(0, combinedCols);
      const text = raw.slice(combinedCols);
      const hasAdd = prefix.includes("+");
      const hasDel = prefix.includes("-");
      if (raw === "" || (!hasAdd && !hasDel)) {
        current.lines.push({ kind: "context", text, oldNo: oldNo++, newNo: newNo++ });
        remainingOld--;
        remainingNew--;
      } else if (hasAdd && !hasDel) {
        additions++;
        current.lines.push({ kind: "add", text, newNo: newNo++ });
        remainingNew--;
      } else {
        deletions++;
        current.lines.push({ kind: "del", text, oldNo: oldNo++ });
        remainingOld--;
      }
      continue;
    }

    if (raw.startsWith("+")) {
      additions++;
      current.lines.push({ kind: "add", text: raw.slice(1), newNo: newNo++ });
      remainingNew--;
    } else if (raw.startsWith("-")) {
      deletions++;
      current.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++ });
      remainingOld--;
    } else if (raw.startsWith(" ") || raw === "") {
      current.lines.push({
        kind: "context",
        text: raw.slice(1),
        oldNo: oldNo++,
        newNo: newNo++,
      });
      remainingOld--;
      remainingNew--;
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
