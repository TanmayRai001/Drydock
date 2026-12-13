/**
 * Git history secret hunt: secrets and .env files that were committed in the
 * last N commits and later removed, so the developer believes they are gone.
 *
 * Only *added* lines are inspected (`--unified=0`, deletions filtered out).
 * Anything still present in the current tree is left to the secrets detector,
 * so the same key is never reported twice.
 *
 * With a shallow clone the oldest fetched commit has no parent and diffs as
 * the entire tree. That is expected: its contents are mostly still present
 * and get filtered out; anything deleted later is attributed to that commit.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { runGit } from "../fetch";
import { classifyPath, isEnvExample, isEnvFile, isSkippedPath, LOCKFILES, SKIP_DIRS } from "../files";
import type { Detector, Finding, ScanContext, Severity } from "../types";
import { findingId, isTestPath } from "../util";
import { findSecrets, isSensitiveEnvEntry, parseEnv, redactAll, redactedSnippet, scrubFinding, type SecretMatch } from "./secrets";

export interface HistoryOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Cap on `git log` output; beyond it the oldest commits are not scanned. */
  maxBytes?: number;
}

export interface HistoryResult {
  findings: Finding[];
  commitsScanned: number;
  notes: string[];
}

interface CommitInfo {
  sha: string;
  date: string;
  subject: string;
  /** 0 = newest. */
  order: number;
}

/** Added lines of one file in one commit. */
interface Block {
  commit: CommitInfo;
  file: string;
  added: { n: number; text: string }[];
}

const MARK = "\u0001";
/** History findings kept per file per commit (the code rules use the same cap). */
const MAX_PER_BLOCK = 25;
/** Fingerprints x bytes of current files that may be checked in memory before git grep. */
const IN_MEMORY_CHECK_BUDGET = 200_000_000;

/** Pathspecs that keep dependency, build and lock files out of the log. */
function excludePathspecs(): string[] {
  const out = ["."];
  for (const d of SKIP_DIRS) out.push(`:(exclude,glob)**/${d}/**`);
  for (const f of LOCKFILES) out.push(`:(exclude,glob)**/${f}`);
  out.push(":(exclude,glob)**/*.min.js", ":(exclude,glob)**/*.map");
  return out;
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/**
 * Undoes git's C-style path quoting (`"a\tb\n\303\251"`): one pass, so an escaped backslash
 * followed by "t" stays a backslash and a "t", and octal escapes are UTF-8 bytes.
 */
export function unquoteGitPath(quoted: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < quoted.length; i++) {
    const c = quoted[i];
    if (c !== "\\" || i + 1 >= quoted.length) {
      const cp = quoted.codePointAt(i) as number;
      if (cp > 0xffff) i++;
      bytes.push(...Buffer.from(String.fromCodePoint(cp), "utf8"));
      continue;
    }
    const next = quoted[++i];
    const oct = /^[0-3][0-7]{2}/.exec(quoted.slice(i, i + 3));
    if (oct) {
      bytes.push(Number.parseInt(oct[0], 8));
      i += 2;
    } else bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Strips git's `b/` prefix and C-style quoting from a `+++` header path. */
function headerPath(raw: string): string | null {
  let p = raw.trim();
  if (p === "/dev/null") return null;
  if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) p = unquoteGitPath(p.slice(1, -1));
  return p.startsWith("b/") ? p.slice(2) : p;
}

/** Parses `git log -p --unified=0` output into per-commit, per-file added lines. */
export function parseLog(out: string): { commits: CommitInfo[]; blocks: Block[] } {
  const commits: CommitInfo[] = [];
  const blocks: Block[] = [];
  let commit: CommitInfo | null = null;
  let block: Block | null = null;
  let inHunk = false;
  let newLine = 0;

  for (const line of out.split("\n")) {
    if (line.startsWith(MARK)) {
      const [sha = "", date = "", ...subject] = line.slice(1).split("\t");
      commit = { sha, date, subject: subject.join("\t"), order: commits.length };
      commits.push(commit);
      block = null;
      inHunk = false;
      continue;
    }
    if (!commit) continue;
    if (line.startsWith("diff --git ")) {
      block = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith("+++ ")) {
      const p = headerPath(line.slice(4));
      block = p ? { commit, file: p, added: [] } : null;
      if (block) blocks.push(block);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      newLine = Number(hunk[1]);
      continue;
    }
    if (!inHunk || !block) continue;
    if (line.startsWith("+")) {
      block.added.push({ n: newLine, text: line.slice(1) });
      newLine++;
    } else if (line.startsWith(" ")) {
      newLine++;
    }
  }
  return { commits, blocks: blocks.filter((b) => b.added.length > 0) };
}

/** Which fingerprints still occur somewhere in the current tree. */
async function stillPresent(ctx: ScanContext, fingerprints: string[], signal?: AbortSignal): Promise<{ present: Set<string>; ok: boolean }> {
  const present = new Set<string>();
  // A quick in-memory check first, unless it would be fingerprints x bytes of work (thousands of
  // old keys against a large tree took minutes); git grep below matches all patterns in one pass.
  const bytes = ctx.files.reduce((n, f) => n + f.content.length, 0);
  if (fingerprints.length * bytes <= IN_MEMORY_CHECK_BUDGET) {
    for (const fp of fingerprints) if (ctx.files.some((f) => f.content.includes(fp))) present.add(fp);
  }
  const rest = fingerprints.filter((fp) => !present.has(fp));
  if (rest.length === 0) return { present, ok: true };
  // Patterns go through stdin so secrets never appear in a process argument list.
  const r = await runGit(["grep", "--no-color", "-I", "-h", "-o", "-F", "-f", "-"], {
    cwd: ctx.root,
    input: rest.join("\n") + "\n",
    timeoutMs: 30_000,
    maxBytes: 16 * 1024 * 1024,
    signal,
  }).catch((e: unknown) => {
    if (signal?.aborted) throw e;
    return null;
  });
  // Exit 1 means "no matches"; anything else is a failure we tolerate.
  if (!r || (r.code !== 0 && r.code !== 1)) return { present, ok: false };
  for (const l of r.stdout.split("\n")) if (l) present.add(l);
  return { present, ok: true };
}

async function trackedSet(root: string): Promise<Set<string> | null> {
  const r = await runGit(["ls-files", "-z"], { cwd: root, timeoutMs: 20_000, maxBytes: 32 * 1024 * 1024 }).catch(() => null);
  if (!r || r.code !== 0 || r.truncated) return null;
  return new Set(r.stdout.split("\0").filter(Boolean));
}

function testish(file: string): boolean {
  return isTestPath(file) || /^\.env\.(test|testing|ci)(\.|$)/i.test(path.posix.basename(file));
}

function commitField(c: CommitInfo, values: string[]) {
  // A commit subject could itself contain a secret ("remove sk_live_..."), so redact it too.
  const inSubject = findSecrets(c.subject).map((s) => s.value);
  return { sha: c.sha.slice(0, 7), date: c.date, message: redactAll(c.subject.trim(), [...values, ...inSubject]).slice(0, 200) };
}

interface Candidate {
  match: SecretMatch;
  block: Block;
  /** Every raw value in the block, for snippet redaction. */
  blockValues: string[];
}

export async function scanHistory(ctx: ScanContext, opts: HistoryOptions = {}): Promise<HistoryResult> {
  const notes: string[] = [];
  if (!ctx.hasGit) return { findings: [], commitsScanned: 0, notes };
  const depth = Math.max(1, Math.floor(ctx.historyDepth || 20));

  // The last N commits, counted on the full history. (A pathspec on `git log -n`
  // would count only commits touching matching files and reach further back.)
  const revs = await runGit(["rev-list", `--max-count=${depth}`, "HEAD"], { cwd: ctx.root, timeoutMs: 20_000, signal: opts.signal });
  const shas = revs.code === 0 ? revs.stdout.split("\n").filter((l) => /^[0-9a-f]{40}$/.test(l)) : [];
  if (shas.length === 0) {
    // Empty repositories (no HEAD) land here.
    if (!/does not have any commits|ambiguous argument 'HEAD'|unknown revision/i.test(revs.stderr)) notes.push("Git history could not be read.");
    return { findings: [], commitsScanned: 0, notes };
  }
  if (shas.length >= depth) notes.push(`History limited to the last ${depth} commits.`);

  const res = await runGit(
    [
      "log", "--no-walk=unsorted", "-p", "--unified=0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames",
      "--diff-filter=d", `--format=${MARK}%H%x09%cI%x09%s`, ...shas, "--",
      ...excludePathspecs(),
    ],
    { cwd: ctx.root, timeoutMs: opts.timeoutMs ?? 60_000, maxBytes: opts.maxBytes ?? 50 * 1024 * 1024, signal: opts.signal },
  );
  if (res.timedOut) notes.push("Reading git history timed out; only part of the history was checked.");
  if (res.truncated) notes.push("Git history was too large to read in full; the oldest commits in range were skipped.");
  if (res.code !== 0 && !res.truncated && !res.timedOut) {
    notes.push("Git history could not be read.");
    return { findings: [], commitsScanned: 0, notes };
  }

  // Commits with no added lines in scanned paths are pruned from the log output.
  const { blocks } = parseLog(res.stdout);

  const candidates: Candidate[] = [];
  const deletedEnv: { block: Block; names: string[]; firstLine: number; values: string[] }[] = [];

  for (const block of blocks) {
    opts.signal?.throwIfAborted();
    if (isSkippedPath(block.file)) continue;
    const kind = classifyPath(block.file);
    const text = block.added.map((a) => a.text).join("\n");
    const matches = findSecrets(text, { generic: kind !== null, bareAssignments: kind !== null && kind !== "code" });
    // findSecrets numbers lines within the joined text; map back to real line numbers.
    for (const m of matches) {
      m.line = block.added[m.line - 1]?.n ?? m.line;
      m.endLine = block.added[m.endLine - 1]?.n ?? m.endLine;
    }
    const isEnv = isEnvFile(block.file);
    const entries = isEnv ? parseEnv(text) : [];
    const blockValues = [...matches.flatMap((m) => [m.value, ...m.related]), ...entries.map((e) => e.value).filter((v) => v.length >= 6)];

    let kept = 0;
    for (const m of matches) {
      if (isEnv && !isEnvExample(block.file) && m.kind === "generic") continue; // covered by the env-file finding
      // Same cap as the code rules: past a few dozen, more rows from one file add nothing, and
      // each one is redacted against every value in the block (quadratic on a file of keys).
      if (++kept > MAX_PER_BLOCK) break;
      candidates.push({ match: m, block, blockValues });
    }
    if (isEnv && !isEnvExample(block.file)) {
      const providerValues = matches.filter((m) => m.kind === "provider").map((m) => m.value);
      const sensitive = entries.filter((e) => isSensitiveEnvEntry(e, providerValues));
      if (sensitive.length > 0) {
        deletedEnv.push({ block, names: sensitive.map((e) => e.name), firstLine: block.added[sensitive[0].line - 1]?.n ?? 1, values: blockValues });
      }
    }
  }

  // Earliest commit wins (git log lists newest first, so the highest order).
  const byFingerprint = new Map<string, Candidate>();
  for (const c of candidates) {
    const prev = byFingerprint.get(c.match.fingerprint);
    if (!prev || c.block.commit.order > prev.block.commit.order) byFingerprint.set(c.match.fingerprint, c);
  }

  const { present, ok } = await stillPresent(ctx, [...byFingerprint.keys()], opts.signal);
  if (!ok) notes.push("Could not fully check whether old secrets are still in the current code; some history findings may duplicate current ones.");

  const findings: Finding[] = [];
  for (const [fp, c] of byFingerprint) {
    if (present.has(fp)) continue;
    const { match: m, block } = c;
    const lines = new Map(block.added.map((a) => [a.n, a.text]));
    const f: Finding = {
      id: findingId("secret.history", block.file, m.line, `${block.commit.sha}:${m.provider}:${m.column}`),
      ruleId: "secret.history",
      severity: m.severity,
      title: `${m.label} was removed from ${path.posix.basename(block.file)} but is still in git history`,
      file: block.file,
      line: m.line,
      snippet: redactedSnippet((n) => lines.get(n), m.line, m.endLine, { values: c.blockValues, maskAssignments: isEnvFile(block.file) }),
      evidence: `${m.evidence} (added in commit ${block.commit.sha.slice(0, 7)})`,
      commit: commitField(block.commit, c.blockValues),
      inTestCode: testish(block.file),
      confidence: m.confidence,
    };
    findings.push(scrubFinding(f, c.blockValues));
  }

  // .env files committed with real values and no longer in the tree.
  if (deletedEnv.length > 0) {
    const tracked = await trackedSet(ctx.root);
    const earliest = new Map<string, (typeof deletedEnv)[number]>();
    for (const d of deletedEnv) {
      const prev = earliest.get(d.block.file);
      if (!prev || d.block.commit.order > prev.block.commit.order) earliest.set(d.block.file, d);
    }
    for (const [file, d] of earliest) {
      const exists = tracked ? tracked.has(file) : await lstat(path.join(ctx.root, file)).then(() => true, () => false);
      if (exists) continue;
      const lines = new Map(d.block.added.map((a) => [a.n, a.text]));
      const severity: Severity = "critical";
      const f: Finding = {
        id: findingId("secret.history", file, 0, `env:${d.block.commit.sha}`),
        ruleId: "secret.history",
        severity,
        title: `${path.posix.basename(file)} with real credentials was deleted but is still in git history`,
        file,
        line: d.firstLine,
        snippet: redactedSnippet((n) => lines.get(n), d.firstLine, d.firstLine, { values: d.values, maskAssignments: true }),
        evidence: `Values set for ${d.names.slice(0, 5).join(", ")}${d.names.length > 5 ? ` and ${d.names.length - 5} more` : ""} (added in commit ${d.block.commit.sha.slice(0, 7)})`,
        commit: commitField(d.block.commit, d.values),
        inTestCode: testish(file),
        confidence: "high",
      };
      findings.push(scrubFinding(f, d.values));
    }
  }

  return { findings, commitsScanned: shas.length, notes };
}

export const detectHistory: Detector = async (ctx) => (await scanHistory(ctx)).findings;
