/**
 * Safe acquisition of the code to scan.
 *
 * Scanned repositories are hostile input. Everything here is built so that a
 * malicious repo cannot run code, escape its temp directory, prompt for
 * credentials, or exhaust the disk:
 *  - URLs are parsed by hand against a strict allow-list (no `new URL()`
 *    normalisation tricks such as percent-encoding, backslashes or `..`).
 *  - git runs via spawn with an argument array (never a shell string), with
 *    hooks, fsmonitor, symlinks, submodules and the file:// protocol disabled.
 *  - Clones are time-boxed and size-capped while they run, not only after.
 */
import { spawn } from "node:child_process";
import { lstat, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ShipcheckErrorCode =
  | "invalid-target"
  | "local-not-allowed"
  | "not-found"
  | "timeout"
  | "too-large"
  | "aborted"
  | "network"
  | "clone-failed";

/** An error whose `message` is safe and friendly enough to show to the user as-is. */
export class ShipcheckError extends Error {
  readonly code: ShipcheckErrorCode;
  constructor(code: ShipcheckErrorCode, message: string) {
    super(message);
    this.name = "ShipcheckError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

export interface ParsedRepo {
  owner: string;
  repo: string;
  /** Always https://github.com/<owner>/<repo>.git */
  cloneUrl: string;
  /** Canonical web URL, https://github.com/<owner>/<repo> */
  webUrl: string;
}

export type ParseResult = ({ ok: true } & ParsedRepo) | { ok: false; message: string };

// GitHub usernames: alphanumerics and single hyphens, no leading/trailing hyphen, 1-39 chars.
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
// Branch names in a /tree/<branch> suffix. We only validate and drop them.
const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,255}$/;

const HINT = "Paste a public GitHub repository link like https://github.com/owner/repo.";

function fail(message: string): ParseResult {
  return { ok: false, message };
}

/**
 * Accepts only https://github.com/<owner>/<repo>, optionally followed by `.git`,
 * a trailing slash, or a `/tree/<branch>` path (normalised away).
 */
export function parseGitHubUrl(input: string): ParseResult {
  if (typeof input !== "string") return fail(HINT);
  const s = input.trim();
  if (!s) return fail(HINT);
  if (s.length > 400) return fail("That link is too long to be a GitHub repository URL.");
  // Any whitespace or control character inside the URL is suspicious.
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return fail("The link contains spaces or invisible characters. " + HINT);

  const lower = s.toLowerCase();
  if (lower.startsWith("http://")) return fail("Only https:// links are accepted. " + HINT);
  if (lower.startsWith("git@") || lower.startsWith("ssh://") || lower.startsWith("git://")) {
    return fail("SSH and git:// links are not supported. " + HINT);
  }
  if (lower.startsWith("file:") || s.startsWith("/") || s.startsWith(".") || s.startsWith("~")) {
    return fail("Local paths are not accepted here. " + HINT);
  }
  if (!lower.startsWith("https://")) return fail(HINT);

  const rest = s.slice("https://".length);
  // Characters that enable credential smuggling, ports, queries, fragments or encoding tricks.
  if (rest.includes("@")) return fail("Links with a username or password are not accepted. " + HINT);
  if (/[?#]/.test(rest)) return fail("Remove the ?query or #fragment from the link. " + HINT);
  if (/[%\\]/.test(rest)) return fail("The link contains encoded or unusual characters. " + HINT);

  const slash = rest.indexOf("/");
  const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
  if (host.includes(":")) return fail("Links with a port number are not accepted. " + HINT);
  if (host !== "github.com") return fail("Only github.com repositories can be scanned. " + HINT);
  if (slash === -1) return fail(HINT);

  let pathPart = rest.slice(slash + 1);
  if (pathPart.endsWith("/")) pathPart = pathPart.slice(0, -1);
  const segs = pathPart.split("/");
  if (segs.length < 2) return fail("The link needs both an owner and a repository name. " + HINT);

  const owner = segs[0];
  let repo = segs[1];
  const tail = segs.slice(2);
  if (tail.length > 0) {
    // Only /tree/<branch...> is tolerated after owner/repo.
    if (tail[0] !== "tree" || tail.length < 2) return fail("Link to the repository itself, not a file or page inside it. " + HINT);
    const branch = tail.slice(1).join("/");
    if (!BRANCH_RE.test(branch) || tail.slice(1).some((p) => p === "" || p === "." || p === "..")) {
      return fail("That branch name looks invalid. " + HINT);
    }
  }
  if (repo.toLowerCase().endsWith(".git")) repo = repo.slice(0, -4);

  if (!OWNER_RE.test(owner)) return fail("That GitHub owner name is not valid. " + HINT);
  if (!REPO_RE.test(repo) || repo === "." || repo === "..") return fail("That repository name is not valid. " + HINT);

  return {
    ok: true,
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    webUrl: `https://github.com/${owner}/${repo}`,
  };
}

// ---------------------------------------------------------------------------
// Running git safely
// ---------------------------------------------------------------------------

/** Config flags passed to every git invocation. Repos cannot override `-c` values. */
export const SAFE_GIT_CONFIG: string[] = [
  "-c", "core.symlinks=false",
  "-c", "protocol.file.allow=never",
  "-c", "protocol.ext.allow=never",
  "-c", "core.hooksPath=/dev/null",
  "-c", "submodule.recurse=false",
  "-c", "core.fsmonitor=false",
  "-c", "core.quotepath=off",
];

// Variables that would redirect git to a different repository or config.
const STRIP_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_EXTERNAL_DIFF", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_PAGER", "GIT_EDITOR"];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of STRIP_ENV) delete env[k];
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_LFS_SKIP_SMUDGE = "1";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_ASKPASS = "/bin/true";
  env.SSH_ASKPASS = "/bin/true";
  env.GCM_INTERACTIVE = "never";
  env.GIT_PAGER = "cat";
  env.LC_ALL = "C";
  return env;
}

export interface RunGitOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Stop reading (and kill git) once stdout exceeds this many bytes. */
  maxBytes?: number;
  signal?: AbortSignal;
  /** Written to git's stdin, then stdin is closed. */
  input?: string;
}

export interface RunGitResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** stdout hit maxBytes and git was stopped early. */
  truncated: boolean;
  timedOut: boolean;
}

/** Kill git and everything it spawned (remote helpers, index-pack). */
function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Runs `git <SAFE_GIT_CONFIG> <args>` without a shell. Resolves with the exit
 * code and output; rejects only with ShipcheckError("aborted") or a spawn error.
 */
export function runGit(args: string[], opts: RunGitOptions = {}): Promise<RunGitResult> {
  const { cwd, timeoutMs = 60_000, maxBytes = 16 * 1024 * 1024, signal, input } = opts;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ShipcheckError("aborted", "The scan was cancelled."));
    const child = spawn("git", [...SAFE_GIT_CONFIG, ...args], {
      cwd,
      env: gitEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      // Own process group, so a kill reaches git's helper processes too.
      detached: true,
      windowsHide: true,
    });
    const out: Buffer[] = [];
    let outBytes = 0;
    let err = "";
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      killTree(child.pid);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      if (outBytes + chunk.length > maxBytes) {
        out.push(chunk.subarray(0, maxBytes - outBytes));
        outBytes = maxBytes;
        truncated = true;
        killTree(child.pid);
        return;
      }
      out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 64 * 1024) err += chunk.toString("utf8");
    });
    child.stdin.on("error", () => {
      /* git may exit before reading stdin */
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();

    const finish = (code: number | null, spawnErr?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (aborted) return reject(new ShipcheckError("aborted", "The scan was cancelled."));
      if (spawnErr) return reject(spawnErr);
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: err, truncated, timedOut });
    };
    child.on("error", (e) => finish(null, e));
    child.on("close", (code) => finish(code));
  });
}

// ---------------------------------------------------------------------------
// Cloning
// ---------------------------------------------------------------------------

export interface CloneOptions {
  /** Commits of history to fetch (default 20). */
  depth?: number;
  signal?: AbortSignal;
  /** Default 60 s. */
  timeoutMs?: number;
  /** Default 150 MB, measured on disk including .git. */
  maxBytes?: number;
}

export interface CloneResult {
  dir: string;
  sizeBytes: number;
  /** Removes the clone. Safe to call more than once. */
  cleanup: () => Promise<void>;
}

const MB = 1024 * 1024;

/**
 * On-disk size of a directory tree (lstat, symlinks not followed). Stops
 * counting once `stopAt` is exceeded, so polling a huge tree stays cheap.
 */
export async function dirSize(dir: string, stopAt = Number.POSITIVE_INFINITY): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const d = stack.pop() as string;
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      continue; // directory vanished mid-clone (git renames temp files)
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        stack.push(p);
        continue;
      }
      try {
        total += (await lstat(p)).size;
      } catch {
        /* removed while walking */
      }
      if (total > stopAt) return total;
    }
  }
  return total;
}

function friendlyCloneError(stderr: string): ShipcheckError {
  const s = stderr.toLowerCase();
  if (s.includes("repository not found") || s.includes("could not read username") || s.includes("authentication failed") || s.includes("terminal prompts disabled") || s.includes("returned error: 403") || s.includes("returned error: 404")) {
    return new ShipcheckError("not-found", "We couldn't find that repository. It may be private, renamed or misspelled. Shipcheck can only scan public GitHub repositories.");
  }
  if (s.includes("could not resolve host") || s.includes("failed to connect") || s.includes("connection timed out") || s.includes("connection reset") || s.includes("unable to access")) {
    return new ShipcheckError("network", "We couldn't reach GitHub to download the repository. Please try again in a moment.");
  }
  return new ShipcheckError("clone-failed", "Downloading the repository failed. Check the link and try again.");
}

/** Shallow-clones a public GitHub repo into a fresh temp directory. */
export async function cloneRepo(url: string, opts: CloneOptions = {}): Promise<CloneResult> {
  const parsed = parseGitHubUrl(url);
  if (!parsed.ok) throw new ShipcheckError("invalid-target", parsed.message);
  const depth = Math.max(1, Math.min(200, Math.floor(opts.depth ?? 20)));
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const maxBytes = opts.maxBytes ?? 150 * MB;

  const base = await mkdtemp(path.join(tmpdir(), "shipcheck-"));
  const dir = path.join(base, "repo");
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await rm(base, { recursive: true, force: true });
  };

  // Our own abort controller lets the size watchdog stop the clone too.
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  let tooBig = false;
  let polling = false;
  const watchdog = setInterval(() => {
    if (polling) return;
    polling = true;
    dirSize(base, maxBytes)
      .then((n) => {
        if (n > maxBytes) {
          tooBig = true;
          ctrl.abort();
        }
      })
      .finally(() => {
        polling = false;
      });
  }, 1500);

  try {
    const res = await runGit(
      ["clone", "--depth", String(depth), "--single-branch", "--no-tags", "--quiet", "--", parsed.cloneUrl, dir],
      { timeoutMs, signal: ctrl.signal, maxBytes: 1024 * 1024 },
    ).catch((e: unknown) => {
      if (tooBig) throw tooLarge(maxBytes);
      throw e;
    });
    if (res.timedOut) {
      throw new ShipcheckError("timeout", `Downloading the repository took longer than ${Math.max(1, Math.round(timeoutMs / 1000))} seconds, so we stopped. Very large repositories are not supported yet.`);
    }
    if (res.code !== 0) throw friendlyCloneError(res.stderr);

    const sizeBytes = await dirSize(base, maxBytes);
    if (sizeBytes > maxBytes) throw tooLarge(maxBytes);
    return { dir, sizeBytes, cleanup };
  } catch (e) {
    await cleanup().catch(() => undefined);
    if (opts.signal?.aborted) throw new ShipcheckError("aborted", "The scan was cancelled.");
    throw e;
  } finally {
    clearInterval(watchdog);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}

function tooLarge(maxBytes: number): ShipcheckError {
  return new ShipcheckError("too-large", `This repository is larger than ${Math.max(1, Math.round(maxBytes / MB))} MB, which is over Shipcheck's size limit.`);
}

// ---------------------------------------------------------------------------
// Target resolution (GitHub URL or, when allowed, a local directory)
// ---------------------------------------------------------------------------

export interface AcquireOptions extends CloneOptions {
  /** Allow absolute local directories. Defaults to SHIPCHECK_ALLOW_LOCAL === "1". */
  allowLocal?: boolean;
}

export interface AcquiredTarget {
  dir: string;
  /** Human label for the result: canonical GitHub URL or the local path. */
  label: string;
  isLocal: boolean;
  cleanup: () => Promise<void>;
}

/** True when `target` looks like a filesystem path rather than a URL. */
export function looksLikeLocalPath(target: string): boolean {
  const t = target.trim();
  return t.startsWith("/") || t.startsWith("./") || t.startsWith("../") || t.startsWith("~") || /^[A-Za-z]:[\\/]/.test(t);
}

export async function acquireTarget(target: string, opts: AcquireOptions = {}): Promise<AcquiredTarget> {
  const allowLocal = opts.allowLocal ?? process.env.SHIPCHECK_ALLOW_LOCAL === "1";
  const t = typeof target === "string" ? target.trim() : "";

  if (looksLikeLocalPath(t)) {
    if (!allowLocal) {
      throw new ShipcheckError("local-not-allowed", "Local folders can only be scanned in local mode. " + HINT);
    }
    if (!path.isAbsolute(t)) throw new ShipcheckError("invalid-target", "Use an absolute path for local scans.");
    const st = await stat(t).catch(() => null);
    if (!st || !st.isDirectory()) throw new ShipcheckError("invalid-target", "That local folder does not exist.");
    // Scanned in place: nothing to clean up.
    return { dir: path.resolve(t), label: path.resolve(t), isLocal: true, cleanup: async () => undefined };
  }

  const parsed = parseGitHubUrl(t);
  if (!parsed.ok) throw new ShipcheckError("invalid-target", parsed.message);
  const clone = await cloneRepo(parsed.cloneUrl, opts);
  return { dir: clone.dir, label: parsed.webUrl, isLocal: false, cleanup: clone.cleanup };
}
