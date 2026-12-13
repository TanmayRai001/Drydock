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
import { GITHUB_URL_HINT as HINT, parseGitHubUrl } from "./github-url";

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
// URL validation lives in ./github-url (pure, so the browser form can use it too)
// ---------------------------------------------------------------------------

export { parseGitHubUrl, type ParsedRepo, type ParseResult } from "./github-url";

// ---------------------------------------------------------------------------
// Running git safely
// ---------------------------------------------------------------------------

const DEV_NULL = process.platform === "win32" ? "NUL" : "/dev/null";

/** Config flags passed to every git invocation. Repos cannot override `-c` values. */
export const SAFE_GIT_CONFIG: string[] = [
  "-c", "core.symlinks=false",
  // Only https may be used, whatever an insteadOf rule or remote helper would prefer.
  "-c", "protocol.allow=never",
  "-c", "protocol.https.allow=always",
  "-c", "protocol.file.allow=never",
  "-c", "protocol.ext.allow=never",
  // Never send the host's credentials: a credential helper or an extra auth header would let
  // anyone use the scanner to read private repositories the host machine can access.
  "-c", "credential.helper=",
  "-c", "http.extraHeader=",
  "-c", `core.hooksPath=${DEV_NULL}`,
  "-c", "submodule.recurse=false",
  "-c", "core.fsmonitor=false",
  "-c", "core.quotepath=off",
];

/**
 * Environment variables git may see. Everything else (API keys, tokens, GIT_* overrides that
 * would redirect git to another repository, config, ssh command or pager) is dropped.
 */
const ENV_ALLOW = new Set([
  "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "CURL_CA_BUNDLE", "GIT_EXEC_PATH",
]);

function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Case-insensitive: Windows spells it "Path", proxies are often lower-case.
    if (v !== undefined && ENV_ALLOW.has(k.toUpperCase())) env[k] = v;
  }
  // Ignore the host's global and system git config (credential helpers, insteadOf rewrites
  // to ssh, aliases). Proxies still work through the environment variables above.
  env.GIT_CONFIG_GLOBAL = DEV_NULL;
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
      env: gitEnv() as NodeJS.ProcessEnv,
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

  const deadline = Date.now() + timeoutMs;
  const timeoutError = () =>
    new ShipcheckError("timeout", `Downloading the repository took longer than ${Math.max(1, Math.round(timeoutMs / 1000))} seconds, so we stopped. Very large repositories are not supported yet.`);
  const git = (args: string[], cwd?: string, maxOut = 1024 * 1024) =>
    runGit(args, { cwd, timeoutMs: Math.max(1000, deadline - Date.now()), signal: ctrl.signal, maxBytes: maxOut }).catch((e: unknown) => {
      if (tooBig) throw tooLarge(maxBytes);
      throw e;
    });

  try {
    // Fetch without writing the work tree, so its size can be checked before anything is
    // written: git objects are compressed, and one small blob of zeros (or one blob listed
    // under thousands of paths) can expand to gigabytes on checkout, far faster than the
    // size watchdog polls.
    const res = await git(["clone", "--no-checkout", "--depth", String(depth), "--single-branch", "--no-tags", "--quiet", "--", parsed.cloneUrl, dir]);
    if (res.timedOut) throw timeoutError();
    if (res.code !== 0) throw friendlyCloneError(res.stderr);

    const tree = await git(["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"], dir, 64 * MB);
    if (tree.timedOut) throw timeoutError();
    if (tree.truncated) throw tooLarge(maxBytes);
    // An empty repository has no HEAD: nothing to check out.
    if (tree.code === 0) {
      const packBytes = await dirSize(base, maxBytes);
      if (packBytes + workTreeBytes(tree.stdout) > maxBytes) throw tooLarge(maxBytes);
      // Millions of empty files cost nothing in bytes but a long checkout and walk.
      if (countEntries(tree.stdout) > MAX_TREE_ENTRIES) {
        throw new ShipcheckError("too-large", `This repository has more than ${MAX_TREE_ENTRIES.toLocaleString("en-US")} files, which is over Shipcheck's limit.`);
      }
      const co = await git(["checkout", "--quiet", "--force", "HEAD"], dir);
      if (co.timedOut) throw timeoutError();
      if (co.code !== 0) throw new ShipcheckError("clone-failed", "Downloading the repository failed. Check the link and try again.");
    }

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

/** Most files a clone may check out (the file walk visits at most this many entries too). */
export const MAX_TREE_ENTRIES = 200_000;

function countEntries(lsTree: string): number {
  let n = 0;
  for (let i = lsTree.indexOf("\0"); i !== -1; i = lsTree.indexOf("\0", i + 1)) n++;
  return n;
}

/**
 * Bytes a checkout of `git ls-tree -r -l -z` output would write (blob sizes; submodule entries
 * have no size). Unparseable entries count as infinitely large, so they fail closed.
 */
export function workTreeBytes(lsTree: string): number {
  let total = 0;
  for (const entry of lsTree.split("\0")) {
    if (!entry) continue;
    const m = /^\d{6} (\w+) [0-9a-f]+ +(\d+|-)\t/.exec(entry);
    if (!m) return Number.POSITIVE_INFINITY;
    if (m[1] === "blob") total += Number(m[2]);
  }
  return total;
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
