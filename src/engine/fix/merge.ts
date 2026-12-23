/**
 * Combining several patches to one file.
 *
 * A patch replaces a region: its changed lines plus a few unchanged lines around them. Two fixes
 * on neighbouring lines have overlapping regions without changing the same line, so comparing
 * regions would refuse combinations that are fine. This module reduces each patch to the lines it
 * really changes and only calls it a conflict when those collide.
 *
 * Pure text logic with no Node imports: the browser (download, Fix PR dialog) and the server
 * (validating and applying a Fix PR) use the same rules, so they always agree.
 */
import type { Patch } from "../types";
import { diffLines } from "./diff";

export type MergePatch = Pick<Patch, "startLine" | "endLine" | "before" | "after">;

/** Replaces original lines start..end-1 (1-based) with `lines`. start === end inserts before `start`. */
export interface LineEdit {
  start: number;
  end: number;
  lines: string[];
}

export interface MergedEdit<T> extends LineEdit {
  /** The patches this edit belongs to (several when they make the identical change). */
  owners: T[];
}

export interface MergeResult<T> {
  /** Non-overlapping, in file order. */
  edits: MergedEdit<T>[];
  included: T[];
  /** Patches left out because they collide with an included one. */
  skipped: T[];
}

/** Edit scripts longer than this become one "replace everything between" edit: still correct, and cheap. */
const MAX_EDITS = 400;

/** The original and replacement lines of a patch's region, without line endings. */
export function regionLines(p: MergePatch): { before: string[]; after: string[] } {
  const split = (s: string) => s.replace(/\r\n?/g, "\n").split("\n");
  const before = split(p.before);
  const after = p.after === "" ? [] : split(p.after);
  // Some regions carry the final newline of their last line, which is not one more line.
  if (before.length === p.endLine - p.startLine + 2 && before[before.length - 1] === "") {
    before.pop();
    if (after.length > 1 && after[after.length - 1] === "") after.pop();
  }
  return { before, after };
}

/** The lines a patch really changes, in file order. */
export function lineEdits(p: MergePatch): LineEdit[] {
  const { before, after } = regionLines(p);
  const out: LineEdit[] = [];
  let line = p.startLine;
  let open: LineEdit | null = null;
  for (const op of diffLines(before, after, MAX_EDITS)) {
    if (op.kind === " ") {
      open = null;
      line++;
      continue;
    }
    if (!open) out.push((open = { start: line, end: line, lines: [] }));
    if (op.kind === "-") open.end = ++line;
    else open.lines.push(op.text);
  }
  return out;
}

const IMPORT_RE = /^\s*(?:import\s|(?:const|let|var)\s[^=]{1,200}=\s*require\()/;
const DECLARES_RE = /^\s*(?:const|let|class|function)\s+([\w$]{1,100})/;

const isInsert = (e: LineEdit) => e.start === e.end;
const sameEdit = (a: LineEdit, b: LineEdit) =>
  a.start === b.start && a.end === b.end && a.lines.length === b.lines.length && a.lines.every((l, i) => l === b.lines[i]);
const onlyImports = (e: LineEdit) => isInsert(e) && e.lines.length > 0 && e.lines.every((l) => IMPORT_RE.test(l));

/** Two different edits that can't both be made, or whose order would be a guess. */
function collide(a: LineEdit, b: LineEdit): boolean {
  if (isInsert(a) && isInsert(b)) return a.start === b.start && !(onlyImports(a) && onlyImports(b));
  if (isInsert(a)) return b.start < a.start && a.start < b.end;
  if (isInsert(b)) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** Names a patch newly declares: declared by its added lines and not by the lines they replace. */
function newNames(p: MergePatch, edits: LineEdit[]): Set<string> {
  const { before } = regionLines(p);
  const names = (lines: string[]) => lines.map((l) => DECLARES_RE.exec(l)?.[1]).filter((n): n is string => !!n);
  const had = new Set(names(edits.flatMap((e) => before.slice(e.start - p.startLine, e.end - p.startLine))));
  return new Set(names(edits.flatMap((e) => e.lines)).filter((n) => !had.has(n)));
}

/**
 * Merge patches to ONE file. Earlier lines win: a patch that collides with one already taken is
 * skipped whole, never applied in part. The identical edit made by two patches (say, the same new
 * import) is made once.
 */
export function mergePatches<T>(items: T[], patchOf: (item: T) => MergePatch): MergeResult<T> {
  const order = items
    .map((item) => ({ item, patch: patchOf(item) }))
    .sort((x, y) => x.patch.startLine - y.patch.startLine || x.patch.endLine - y.patch.endLine);
  const taken: { item: T; patch: MergePatch; names: Set<string> }[] = [];
  const edits: MergedEdit<T>[] = [];
  const skipped: T[] = [];

  for (const { item, patch } of order) {
    const mine = lineEdits(patch);
    const fresh = mine.filter((e) => !edits.some((o) => sameEdit(e, o)));
    // Two neighbouring fixes that both declare the same helper variable would not compile.
    const names = newNames(patch, fresh);
    const near = taken.filter((t) => t.patch.startLine <= patch.endLine && patch.startLine <= t.patch.endLine);
    const clash = fresh.some((e) => edits.some((o) => collide(e, o))) || near.some((t) => [...names].some((n) => t.names.has(n)));
    if (clash) {
      skipped.push(item);
      continue;
    }
    for (const e of mine) {
      const same = edits.find((o) => sameEdit(e, o));
      if (same) same.owners.push(item);
      else edits.push({ ...e, owners: [item] });
    }
    taken.push({ item, patch, names });
  }
  // Insertions go before a change to the line they precede. The sort is stable for equal keys.
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  return { edits, included: taken.map((t) => t.item), skipped };
}
