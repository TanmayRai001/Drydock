import { recheckFile, type RecheckResult, type RecheckTarget } from "@/engine/fix/recheck";
import { parseGitHubUrl } from "@/engine/github-url";
import { applyPatchesToFile, type Placement } from "./apply";
import { encodePath, GitHubClient, GitHubHttpError } from "./client";
import { FixPrError } from "./errors";
import { buildBody, buildCommitMessage, buildTitle } from "./markdown";
import { FIX_PR_LIMITS, type FixPrSuccess } from "./protocol";
import type { FixPrInput, ValidPatch } from "./validate";

/**
 * Open a pull request with Shipcheck's verified patches.
 *
 *   1. GET the repository: default branch, push permission, archived flag.
 *   2. Resolve the base: head commit of the default branch, and its tree.
 *   3. Read every touched file at that commit (mode and size from the tree, text from the
 *      contents API) and apply the patches in memory. Any mismatch is a conflict, and at this
 *      point nothing has been written to the repository.
 *   4. Write: one blob per file, one tree on top of the base tree, one commit.
 *   5. Create the branch shipcheck/fix-<shortsha>-<timestamp> pointing at that commit. The
 *      branch therefore never exists without the full commit (no half-written branch).
 *   6. Open the pull request. If that fails, the branch is deleted (best effort).
 */

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface FixPrDeps {
  fetch?: FetchLike;
  /** Cancels the whole operation (in addition to the built-in overall timeout). */
  signal?: AbortSignal;
  now?: () => Date;
  callTimeoutMs?: number;
  overallTimeoutMs?: number;
  /** Server-side re-verification of each patched file (tests may replace it; production never does). */
  recheck?: (path: string, original: string, patched: string, targets: RecheckTarget[]) => RecheckResult;
}

/** Total time the server-side re-check of all patched files may take. */
const RECHECK_BUDGET_MS = 20_000;
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

type Step = "repo" | "base" | "read" | "write" | "branch" | "pr";

const SHA40 = /^[0-9a-f]{40}$/;
const PERMISSIONS_HINT =
  "A fine-grained token needs access to this repository with Contents: Read and write and Pull requests: Read and write.";

interface RepoInfo {
  full_name?: unknown;
  default_branch?: unknown;
  archived?: unknown;
  permissions?: { push?: unknown };
}
interface TreeEntry {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
  sha?: unknown;
  size?: unknown;
}
interface TreeInfo {
  sha?: unknown;
  tree?: unknown;
  truncated?: unknown;
}
interface ContentInfo {
  type?: unknown;
  encoding?: unknown;
  content?: unknown;
  size?: unknown;
}

function unexpected(): never {
  throw new FixPrError("github_error", "GitHub sent a response Shipcheck did not expect. Nothing was changed. Please try again.");
}

/** Map anything a GitHub call threw onto our error codes, with a message safe to show. */
export function mapGitHubError(err: unknown, step: Step): FixPrError {
  if (err instanceof FixPrError) return err;
  if (!(err instanceof GitHubHttpError)) throw err;
  const gh = err.githubMessage ? ` (GitHub said: ${err.githubMessage})` : "";

  if (err.status === 0) {
    return new FixPrError(
      "github_error",
      err.timedOut ? "GitHub took too long to answer, so Shipcheck stopped. Please try again." : "Shipcheck couldn't reach GitHub. Please try again in a moment.",
    );
  }
  if (err.rateLimited) {
    return new FixPrError(
      "rate_limited",
      "GitHub is rate-limiting requests made with this token (it limits how quickly commits and pull requests can be created). Wait a few minutes and try again.",
      err.retryAfter,
    );
  }
  if (err.status >= 300 && err.status < 400) {
    return new FixPrError("github_error", "GitHub answered with a redirect that Shipcheck does not follow. If the repository was renamed or moved, use its new address.");
  }
  switch (err.status) {
    case 401:
      return new FixPrError("unauthorized", "GitHub rejected the token. Check that it was pasted in full and has not expired or been revoked.");
    case 403:
      if (step === "repo" || step === "base" || step === "read") {
        return new FixPrError("forbidden", `The token isn't allowed to read this repository. ${PERMISSIONS_HINT}${gh}`);
      }
      if (step === "pr") return new FixPrError("forbidden", `The token can push code but can't open pull requests. ${PERMISSIONS_HINT}${gh}`);
      return new FixPrError("forbidden", `The token can't write to this repository. ${PERMISSIONS_HINT}${gh}`);
    case 404:
      if (step === "repo") {
        return new FixPrError(
          "not_found",
          "GitHub couldn't find that repository with this token. Check the address, and for a fine-grained token make sure this repository is selected under Repository access.",
        );
      }
      if (step === "read") return new FixPrError("conflict", "A file a fix changes no longer exists on the default branch. Scan the repository again to get fresh fixes.");
      if (step === "base") return new FixPrError("conflict", "The repository's default branch could not be read. If it was just renamed, try again.");
      // GitHub answers 404 rather than 403 to some write requests the token may not make.
      return new FixPrError("forbidden", `GitHub refused to write to this repository with this token. ${PERMISSIONS_HINT}`);
    case 409:
      return new FixPrError("conflict", "The repository changed while the pull request was being prepared, or it is empty. Scan it again and retry.");
    case 422:
      if (step === "branch") return new FixPrError("conflict", "A branch with the same name already exists. Please try again.");
      if (step === "pr" && /already exists/i.test(err.githubMessage)) return new FixPrError("conflict", "A pull request for this branch already exists.");
      if (step === "pr" && /no commits between/i.test(err.githubMessage)) return new FixPrError("conflict", "The fixes are already on the default branch, so there is nothing to open.");
      return new FixPrError("github_error", `GitHub refused the request${gh || "."}`);
    default:
      return new FixPrError("github_error", `GitHub returned an error (HTTP ${err.status}). Nothing was merged. Please try again.`);
  }
}

async function step<T>(name: Step, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw mapGitHubError(err, name);
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export function branchName(headSha: string, now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const ts = `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
  return `shipcheck/fix-${headSha.slice(0, 7)}-${ts}`;
}

function decodeFile(info: ContentInfo, file: string): string {
  const name = JSON.stringify(file);
  if (Array.isArray(info)) throw new FixPrError("conflict", `${name} is now a folder, not a file. Scan the repository again.`);
  if (info.type !== "file") throw new FixPrError("conflict", `${name} is no longer a regular file (it may be a symlink or submodule). Scan the repository again.`);
  if (typeof info.size === "number" && info.size > FIX_PR_LIMITS.maxFileBytes) {
    throw new FixPrError("bad_request", `${name} is larger than 1 MB, which is more than Shipcheck will patch.`);
  }
  if (info.encoding !== "base64" || typeof info.content !== "string") {
    throw new FixPrError("bad_request", `${name} is larger than 1 MB, which is more than Shipcheck will patch.`);
  }
  const bytes = Buffer.from(info.content.replace(/\s+/g, ""), "base64");
  if (bytes.byteLength > FIX_PR_LIMITS.maxFileBytes) throw new FixPrError("bad_request", `${name} is larger than 1 MB, which is more than Shipcheck will patch.`);
  try {
    // ignoreBOM keeps a byte-order mark in the string so it is written back unchanged.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new FixPrError("conflict", `${name} is not a UTF-8 text file, so Shipcheck can't patch it.`);
  }
}

export async function createFixPr(input: FixPrInput, deps: FixPrDeps = {}): Promise<FixPrSuccess> {
  const overall = new AbortController();
  const overallMs = deps.overallTimeoutMs ?? FIX_PR_LIMITS.overallTimeoutMs;
  const timer = setTimeout(() => overall.abort(new DOMException("Fix PR timed out", "TimeoutError")), overallMs);
  const signal = deps.signal ? AbortSignal.any([deps.signal, overall.signal]) : overall.signal;
  const gh = new GitHubClient(input.token, {
    fetch: deps.fetch,
    signal,
    callTimeoutMs: deps.callTimeoutMs ?? FIX_PR_LIMITS.githubCallTimeoutMs,
  });

  try {
    return await run(gh, input, deps, signal);
  } catch (err) {
    if (overall.signal.aborted && !(err instanceof FixPrError && err.code !== "github_error")) {
      throw new FixPrError("github_error", "Opening the pull request took longer than a minute, so Shipcheck stopped. Nothing was opened. Please try again.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function run(gh: GitHubClient, input: FixPrInput, deps: FixPrDeps, signal?: AbortSignal): Promise<FixPrSuccess> {
  // 1. Repository and permission.
  const repoInfo = await step("repo", () => gh.get<RepoInfo>(`/repos/${input.owner}/${input.repo}`));
  const info = repoInfo.data;
  if (!info || typeof info !== "object" || typeof info.default_branch !== "string" || !info.default_branch || typeof info.full_name !== "string") unexpected();
  // Use GitHub's canonical owner/name (the repository may have been renamed), validated by the same parser.
  const canonical = parseGitHubUrl(`https://github.com/${info.full_name}`);
  if (!canonical.ok) unexpected();
  const base = `/repos/${canonical.owner}/${canonical.repo}`;
  const defaultBranch = info.default_branch;
  if (info.archived === true) throw new FixPrError("forbidden", "This repository is archived, so it can't receive pull requests.");
  if (info.permissions && info.permissions.push === false) {
    throw new FixPrError(
      "forbidden",
      "This token can read the repository but can't push to it. Shipcheck opens pull requests only on repositories you can push to; it does not fork repositories in this version.",
    );
  }

  // 2. Base commit and tree.
  const ref = await step("base", () => gh.get<{ object?: { sha?: unknown; type?: unknown } }>(`${base}/git/ref/heads/${encodePath(defaultBranch)}`));
  const headSha = ref.data?.object?.sha;
  if (typeof headSha !== "string" || !SHA40.test(headSha)) unexpected();
  const commit = await step("base", () => gh.get<{ tree?: { sha?: unknown } }>(`${base}/git/commits/${headSha}`));
  const baseTree = commit.data?.tree?.sha;
  if (typeof baseTree !== "string" || !SHA40.test(baseTree)) unexpected();

  // 3. Read and patch every touched file. Nothing is written until all of them apply cleanly.
  const byFile = new Map<string, ValidPatch[]>();
  for (const p of input.patches) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p]);
  const files = [...byFile.keys()];

  const entries = await step("base", () => treeEntries(gh, base, baseTree, files));
  for (const file of files) {
    const e = entries.get(file);
    const name = JSON.stringify(file);
    if (!e) throw new FixPrError("conflict", `${name} no longer exists on the default branch. Scan the repository again to get fresh fixes.`);
    if (e.type !== "blob" || (e.mode !== "100644" && e.mode !== "100755")) {
      throw new FixPrError("conflict", `${name} is not a regular file on the default branch (it may be a symlink or submodule).`);
    }
    if (e.size > FIX_PR_LIMITS.maxFileBytes) throw new FixPrError("bad_request", `${name} is larger than 1 MB, which is more than Shipcheck will patch.`);
  }

  const placements = new Map<string, Placement>();
  const patched = await mapLimit(files, 4, async (file) => {
    const res = await step("read", () => gh.get<ContentInfo>(`${base}/contents/${encodePath(file)}?ref=${headSha}`));
    if (!res.data || typeof res.data !== "object") unexpected();
    const original = decodeFile(res.data, file);
    const bom = original.startsWith("\ufeff") ? "\ufeff" : "";
    const applied = applyPatchesToFile(original.slice(bom.length), file, byFile.get(file)!);
    if (!applied.ok) throw new FixPrError("conflict", applied.reason + " No branch or pull request was created.");
    for (const pl of applied.placements) placements.set(pl.findingId, pl);
    return { file, original: original.slice(bom.length), content: bom + applied.content, patchedText: applied.content, mode: entries.get(file)!.mode };
  });

  // 3b. Re-verify every patched file on the server. The request's `verification` flags are a
  // client's claim; this is what makes "verified" in the pull request true. Nothing is written
  // until every file passes.
  const recheck = deps.recheck ?? recheckFile;
  const deadline = Date.now() + RECHECK_BUDGET_MS;
  for (const f of patched) {
    await yieldToEventLoop();
    signal?.throwIfAborted();
    if (Date.now() > deadline) {
      throw new FixPrError("bad_request", "Re-checking the patched files took too long, so nothing was opened. Select fewer patches and try again.");
    }
    const targets: RecheckTarget[] = byFile.get(f.file)!.map((p) => {
      const pl = placements.get(p.findingId);
      return {
        id: p.findingId,
        ruleId: p.ruleId,
        startLine: pl?.startLine ?? p.startLine,
        endLine: pl?.endLine ?? p.endLine,
        newLineCount: p.after === "" ? 0 : p.after.split("\n").length,
      };
    });
    const r = recheck(f.file, f.original, f.patchedText, targets);
    if (!r.ok) throw new FixPrError("conflict", `${r.reason} Nothing was opened.`);
  }

  // 4. One blob per file, one tree, one commit.
  const title = buildTitle(input.patches.length, input.title);
  const blobs = await mapLimit(patched, 4, async (f) => {
    const res = await step("write", () => gh.post<{ sha?: unknown }>(`${base}/git/blobs`, { content: f.content, encoding: "utf-8" }));
    if (typeof res.data?.sha !== "string" || !SHA40.test(res.data.sha)) unexpected();
    return { path: f.file, mode: f.mode, type: "blob", sha: res.data.sha };
  });
  const tree = await step("write", () => gh.post<{ sha?: unknown }>(`${base}/git/trees`, { base_tree: baseTree, tree: blobs }));
  const treeSha = tree.data?.sha;
  if (typeof treeSha !== "string" || !SHA40.test(treeSha)) unexpected();
  const newCommit = await step("write", () =>
    gh.post<{ sha?: unknown }>(`${base}/git/commits`, {
      message: buildCommitMessage(title, input.patches, placements),
      tree: treeSha,
      parents: [headSha],
    }),
  );
  const commitSha = newCommit.data?.sha;
  if (typeof commitSha !== "string" || !SHA40.test(commitSha)) unexpected();

  // 5. The branch, created at the finished commit.
  const now = (deps.now ?? (() => new Date()))();
  let branch = branchName(headSha, now);
  try {
    await gh.post(`${base}/git/refs`, { ref: `refs/heads/${branch}`, sha: commitSha });
  } catch (err) {
    if (!(err instanceof GitHubHttpError && err.status === 422 && /already exists/i.test(err.githubMessage))) throw mapGitHubError(err, "branch");
    branch = `${branch}-${Math.random().toString(16).slice(2, 6).padEnd(4, "0")}`;
    await step("branch", () => gh.post(`${base}/git/refs`, { ref: `refs/heads/${branch}`, sha: commitSha }));
  }

  // 6. The pull request. On failure, remove the branch we just made.
  try {
    const pr = await gh.post<{ number?: unknown; html_url?: unknown }>(`${base}/pulls`, {
      title,
      head: branch,
      base: defaultBranch,
      body: buildBody({ patches: input.patches, placements, baseBranch: defaultBranch, headSha, scannedCommit: input.commit }),
    });
    const number = pr.data?.number;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1) unexpected();
    const html = pr.data?.html_url;
    const expected = `https://github.com/${canonical.owner}/${canonical.repo}/pull/${number}`;
    const url = typeof html === "string" && /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/pull\/\d+$/.test(html) ? html : expected;
    return { url, branch, number };
  } catch (err) {
    await deleteBranch(gh, base, branch);
    throw mapGitHubError(err, "pr");
  }
}

/** Mode, type and size of each wanted path in the base tree. */
async function treeEntries(gh: GitHubClient, base: string, rootSha: string, files: string[]) {
  const out = new Map<string, { mode: string; type: string; size: number }>();
  const add = (path: string, e: TreeEntry) => {
    if (typeof e.mode === "string" && typeof e.type === "string") out.set(path, { mode: e.mode, type: e.type, size: typeof e.size === "number" ? e.size : 0 });
  };

  const rec = await gh.get<TreeInfo>(`${base}/git/trees/${rootSha}?recursive=1`);
  const list = Array.isArray(rec.data?.tree) ? (rec.data.tree as TreeEntry[]) : unexpected();
  const wanted = new Set(files);
  for (const e of list) if (typeof e.path === "string" && wanted.has(e.path)) add(e.path, e);
  if (rec.data.truncated !== true) return out;

  // Very large repositories: GitHub truncates recursive trees. Walk the missing paths one
  // directory at a time instead.
  const dirs = new Map<string, TreeEntry[]>();
  const listDir = async (sha: string): Promise<TreeEntry[]> => {
    const cached = dirs.get(sha);
    if (cached) return cached;
    const r = await gh.get<TreeInfo>(`${base}/git/trees/${sha}`);
    const entries = Array.isArray(r.data?.tree) ? (r.data.tree as TreeEntry[]) : unexpected();
    dirs.set(sha, entries);
    return entries;
  };
  for (const file of files) {
    if (out.has(file)) continue;
    let sha = rootSha;
    const segs = file.split("/");
    for (let i = 0; i < segs.length; i++) {
      const e = (await listDir(sha)).find((x) => x.path === segs[i]);
      if (!e) break;
      if (i === segs.length - 1) add(file, e);
      else if (e.type === "tree" && typeof e.sha === "string" && SHA40.test(e.sha)) sha = e.sha;
      else break;
    }
  }
  return out;
}

async function deleteBranch(gh: GitHubClient, base: string, branch: string) {
  try {
    // Own short deadline: the overall one may already have passed.
    await gh.delete(`${base}/git/refs/heads/${encodePath(branch)}`, { signal: AbortSignal.timeout(10_000) });
  } catch {
    /* best effort: the branch stays, the error the user sees is the original one */
  }
}
