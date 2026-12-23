import { mergePatches } from "@/engine/fix/merge";
import { parseGitHubUrl } from "@/engine/github-url";
import { RULES } from "@/engine/rules/catalog";
import type { PatchVerification } from "@/engine/types";
import { normalizeGitHubUrl } from "@/server/scan/target";
import { FIX_PR_LIMITS as L } from "./protocol";

/** A patch that passed every check. `before`/`after` are LF-normalised. */
export interface ValidPatch {
  findingId: string;
  file: string;
  source: "rule" | "ai";
  startLine: number;
  endLine: number;
  before: string;
  after: string;
  summary: string;
  followUps: string[];
  verification: PatchVerification;
  /** Catalog rule id of the finding: the server re-checks the patch against this rule. */
  ruleId: string;
}

export interface FixPrInput {
  owner: string;
  repo: string;
  commit?: string;
  title?: string;
  token: string;
  patches: ValidPatch[];
}

export type ValidateResult = { ok: true; input: FixPrInput } | { ok: false; message: string };

const TOKEN_RE = /^[A-Za-z0-9_.-]{20,255}$/;
const SHA_RE = /^[0-9a-f]{7,40}$/i;
const FINDING_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
// Control characters other than tab and newline (CR is normalised away before this test).
const CODE_CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const MAX_LINE = 1_000_000;

class Invalid extends Error {}

function fail(message: string): never {
  throw new Invalid(message);
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength;

/**
 * A repository-relative file path we are willing to write: forward slashes only, no leading
 * slash, no empty, "." or ".." segments, no ".git" segment (any case), no control characters,
 * no backslashes, no NUL.
 */
export function checkRepoPath(p: unknown): string | null {
  if (typeof p !== "string") return "must be a string";
  if (p.length === 0 || p.length > L.maxPathChars) return `must be 1 to ${L.maxPathChars} characters`;
  if (CONTROL_RE.test(p) || p.includes("\\")) return "must not contain control characters or backslashes";
  if (p.startsWith("/")) return "must be relative to the repository root";
  if (/^[A-Za-z]:/.test(p)) return "must be relative to the repository root";
  const segs = p.split("/");
  for (const s of segs) {
    if (s === "" || s === "." || s === "..") return "must not contain empty, '.' or '..' segments";
    if (s.toLowerCase() === ".git") return "must not point inside .git";
  }
  return null;
}

const lf = (s: string) => s.replace(/\r\n?/g, "\n");

function str(obj: Record<string, unknown>, key: string, where: string, max: number, opts: { optional?: boolean; allowEmpty?: boolean } = {}): string | undefined {
  const v = obj[key];
  if (v === undefined && opts.optional) return undefined;
  if (typeof v !== "string") fail(`${where}"${key}" must be a string.`);
  if (!opts.allowEmpty && v.trim() === "") fail(`${where}"${key}" must not be empty.`);
  if (v.length > max) fail(`${where}"${key}" must be at most ${max} characters.`);
  return v;
}

function int(obj: Record<string, unknown>, key: string, where: string): number {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_LINE) fail(`${where}"${key}" must be a whole number from 1 to ${MAX_LINE}.`);
  return v;
}

function validatePatch(raw: unknown, i: number): ValidPatch {
  const where = `patches[${i}].`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(`patches[${i}] must be an object.`);
  const p = raw as Record<string, unknown>;

  // Only verified patches, checked first so the reason is clear.
  const v = p.verification;
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(`${where}"verification" must be an object.`);
  const ver = v as Record<string, unknown>;
  if (ver.verified !== true) fail(`patches[${i}] is not verified. Only patches that passed Drydock's re-scan can be opened as a pull request.`);
  if (typeof ver.parses !== "boolean" || typeof ver.findingGone !== "boolean" || typeof ver.newFindings !== "number" || !Number.isInteger(ver.newFindings)) {
    fail(`${where}"verification" must have boolean "parses" and "findingGone" and a whole-number "newFindings".`);
  }
  if (!ver.parses || !ver.findingGone || ver.newFindings !== 0) {
    fail(`patches[${i}] is marked as passing but its checks did not all pass. Only patches with a clean re-scan can be opened as a pull request.`);
  }
  if (ver.note !== undefined && (typeof ver.note !== "string" || ver.note.length > L.maxSummaryChars)) fail(`${where}verification."note" must be a short string.`);

  const findingId = str(p, "findingId", where, 64)!;
  if (!FINDING_ID_RE.test(findingId)) fail(`${where}"findingId" has unexpected characters.`);

  const pathProblem = checkRepoPath(p.file);
  if (pathProblem) fail(`${where}"file" ${pathProblem}.`);
  const file = p.file as string;

  if (p.source !== "rule" && p.source !== "ai") fail(`${where}"source" must be "rule" or "ai".`);

  const startLine = int(p, "startLine", where);
  const endLine = int(p, "endLine", where);
  if (endLine < startLine) fail(`${where}"endLine" must not be before "startLine".`);

  for (const key of ["before", "after"] as const) {
    const t = p[key];
    if (typeof t !== "string") fail(`${where}"${key}" must be a string.`);
    if (utf8Bytes(t) > L.maxPatchTextBytes) fail(`${where}"${key}" must be at most ${L.maxPatchTextBytes / 1024} KB.`);
  }
  let before = lf(p.before as string);
  let after = lf(p.after as string);
  // The text may carry the newline that ends its last line. Only drop it when the declared range
  // says so: a region whose last line is blank ends in a newline too, and that line is real.
  if (before.endsWith("\n") && before.split("\n").length === endLine - startLine + 2) {
    before = before.slice(0, -1);
    if (after.endsWith("\n")) after = after.slice(0, -1);
  }
  if (before === "") fail(`${where}"before" must not be empty.`);
  if (CODE_CONTROL_RE.test(before) || CODE_CONTROL_RE.test(after)) fail(`${where}"before" and "after" must be text without control characters.`);
  if (before.split("\n").length !== endLine - startLine + 1) {
    fail(`${where}"before" must contain exactly the lines ${startLine} to ${endLine}.`);
  }
  if (before === after) fail(`patches[${i}] changes nothing ("before" equals "after").`);

  if (typeof p.diff !== "string" || utf8Bytes(p.diff) > L.maxDiffBytes) fail(`${where}"diff" must be a string of at most ${L.maxDiffBytes / 1024} KB.`);

  const summary = str(p, "summary", where, L.maxSummaryChars, { allowEmpty: true })!;

  const fu = p.followUps;
  if (!Array.isArray(fu) || fu.length > L.maxFollowUps) fail(`${where}"followUps" must be a list of at most ${L.maxFollowUps} items.`);
  const followUps = fu.map((f, j) => {
    if (typeof f !== "string" || f.length > L.maxFollowUpChars) fail(`${where}followUps[${j}] must be a string of at most ${L.maxFollowUpChars} characters.`);
    return f;
  });

  // Required: the server re-verifies each patch against this rule before opening anything.
  if (typeof p.ruleId !== "string" || !Object.prototype.hasOwnProperty.call(RULES, p.ruleId)) fail(`${where}"ruleId" must be a known Drydock rule.`);
  const ruleId = p.ruleId as string;
  if (ruleId.startsWith("secret.")) fail(`patches[${i}] is for a secret. Secrets get no code patch: rotate the key instead.`);

  return {
    findingId,
    file,
    source: p.source,
    startLine,
    endLine,
    before,
    after,
    summary,
    followUps,
    verification: {
      parses: true,
      findingGone: true,
      newFindings: 0,
      verified: true,
      ...(typeof ver.note === "string" ? { note: ver.note } : {}),
    },
    ruleId,
  };
}

/** Validate the parsed JSON body of POST /api/fix-pr. Messages never include the token. */
export function validateFixPrBody(data: unknown): ValidateResult {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data)) fail("Request body must be a JSON object.");
    const body = data as Record<string, unknown>;

    // Token first, so a malformed token never gets near anything else. Its value is never echoed.
    if (typeof body.token !== "string" || body.token.trim() === "") fail("\"token\" must be a GitHub token (a non-empty string).");
    const token = body.token.trim();
    if (!TOKEN_RE.test(token)) fail("\"token\" does not look like a GitHub token. Paste a fine-grained personal access token.");

    const repoRaw = str(body, "repo", "", 400)!;
    const canonical = normalizeGitHubUrl(repoRaw);
    const parsed = parseGitHubUrl(canonical ?? repoRaw.trim());
    if (!parsed.ok) fail(`"repo": ${parsed.message}`);

    let commit: string | undefined;
    if (body.commit !== undefined && body.commit !== null) {
      if (typeof body.commit !== "string" || !SHA_RE.test(body.commit)) fail("\"commit\" must be a 7 to 40 character hex commit sha.");
      commit = body.commit.toLowerCase();
    }

    let title: string | undefined;
    if (body.title !== undefined && body.title !== null) {
      if (typeof body.title !== "string") fail("\"title\" must be a string.");
      const t = body.title.trim();
      if (t.length > L.maxTitleChars) fail(`"title" must be at most ${L.maxTitleChars} characters.`);
      if (CONTROL_RE.test(t)) fail("\"title\" must not contain control characters.");
      if (t) title = t;
    }

    if (!Array.isArray(body.patches) || body.patches.length === 0) fail("\"patches\" must be a non-empty list.");
    if (body.patches.length > L.maxPatches) fail(`At most ${L.maxPatches} patches can go into one pull request.`);
    const patches = body.patches.map(validatePatch);

    const ids = new Set<string>();
    for (const p of patches) {
      if (ids.has(p.findingId)) fail(`Two patches have the same "findingId". Send each fix once.`);
      ids.add(p.findingId);
    }

    // Patches to the same file must not change the same lines (nearby lines are fine).
    const byFile = new Map<string, ValidPatch[]>();
    for (const p of patches) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p]);
    for (const [file, list] of byFile) {
      const [clash] = mergePatches(list, (p) => p).skipped;
      if (clash) fail(`Two patches change the same lines in ${JSON.stringify(file)} (within lines ${clash.startLine}-${clash.endLine}). Send one of them.`);
    }

    return { ok: true, input: { owner: parsed.owner, repo: parsed.repo, commit, title, token, patches } };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, message: err.message };
    throw err;
  }
}
