/**
 * Walks a checkout and decides which files the detectors see.
 *
 * Symlinks are skipped entirely (never followed), so nothing outside the scan
 * root can be read. Files are opened with O_NOFOLLOW as a second guard.
 */
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { SourceFile } from "./types";
import { isTestPath } from "./util";

/** Directory names never descended into (dependencies, build output, caches). */
export const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".output", "coverage",
  "vendor", "bower_components", ".turbo", ".vercel", ".cache", "tmp",
  // Other common generated or cache directories.
  ".svelte-kit", ".yarn", ".pnpm-store", ".parcel-cache", ".expo", ".angular", "storybook-static", ".docusaurus", ".serverless",
]);

export const LOCKFILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock", "npm-shrinkwrap.json"]);

const CODE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
const CONFIG_EXT = new Set([".json", ".yml", ".yaml", ".toml"]);
/** AI coding tool instruction/config files: people paste keys into these. */
const AI_CONFIG_NAMES = new Set([".cursorrules", ".windsurfrules", ".clinerules", "claude.md", "agents.md", "gemini.md", "mcp.json", ".mcp.json"]);
/** Other small config files that commonly carry credentials. */
const OTHER_CONFIG_NAMES = new Set([".npmrc", ".yarnrc", "dockerfile", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]);
/** Key and certificate files: scanned for private key blocks (secrets-only, like config). */
const KEY_EXT = new Set([".pem", ".key", ".p8"]);

export const DEFAULTS = {
  maxFiles: 3000,
  maxTotalBytes: 40 * 1024 * 1024,
  maxFileBytes: 512 * 1024,
  /** "Small" config files only; big JSON/YAML is usually data, not config. */
  maxConfigBytes: 128 * 1024,
  /** Upper bound on directory entries visited, so a pathological tree can't stall the walk. */
  maxEntries: 200_000,
};

/** `.env`, `.env.*` and `*.env`. */
export function isEnvFile(relPath: string): boolean {
  const base = path.posix.basename(relPath).toLowerCase();
  return base === ".env" || base.startsWith(".env.") || (base.endsWith(".env") && base.length > 4);
}

/** Example/template env files: committed on purpose, should hold placeholders only. */
export function isEnvExample(relPath: string): boolean {
  if (!isEnvFile(relPath)) return false;
  const base = path.posix.basename(relPath).toLowerCase();
  return /(^|[._-])(example|examples|sample|samples|template|tmpl|tpl|dist|defaults?|schema)([._-]|$)/.test(base);
}

/** True when any part of the path falls under the skip-lists (used by the history scan too). */
export function isSkippedPath(relPath: string): boolean {
  const parts = relPath.split("/");
  const base = parts[parts.length - 1].toLowerCase();
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return true;
  if (LOCKFILES.has(base)) return true;
  return base.endsWith(".min.js") || base.endsWith(".map");
}

/**
 * Kind of a path, or null when the engine does not scan it. `size` lets
 * config files be limited to small ones.
 */
export function classifyPath(relPath: string, size = 0): SourceFile["kind"] | null {
  if (isSkippedPath(relPath)) return null;
  const base = path.posix.basename(relPath);
  const lower = base.toLowerCase();
  if (isEnvFile(relPath)) return "env";
  const ext = path.posix.extname(lower);
  if (CODE_EXT.has(ext)) return lower.endsWith(".d.ts") ? null : "code";
  if (AI_CONFIG_NAMES.has(lower) || OTHER_CONFIG_NAMES.has(lower)) return "config";
  if (KEY_EXT.has(ext) && size <= DEFAULTS.maxConfigBytes) return "config";
  if (/(^|\/)\.(cursor|windsurf)\//.test(relPath) || /(^|\/)\.github\/copilot-instructions\.md$/.test(relPath)) return "config";
  if (CONFIG_EXT.has(ext) && size <= DEFAULTS.maxConfigBytes) return "config";
  return null;
}

/** `.env.test` style files hold test config, not production secrets. */
function isTestEnv(relPath: string): boolean {
  return /^\.env\.(test|testing|ci)(\.|$)/i.test(path.posix.basename(relPath));
}

/**
 * Bundled or minified code that slipped past the name filters: a few huge
 * lines. Parsing it is slow and its findings are about someone else's code.
 */
function looksMinified(content: string): boolean {
  if (content.length < 20_000) return false;
  const lines = content.split("\n");
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  return longest > 3000 && content.length / lines.length > 300;
}

export interface CollectOptions {
  maxFiles?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
  signal?: AbortSignal;
}

export interface CollectResult {
  files: SourceFile[];
  /** Files seen but not scanned (wrong type, too big, binary, symlink, over the cap). */
  skipped: number;
  truncated: boolean;
  totalBytes: number;
}

interface Candidate {
  rel: string;
  abs: string;
  size: number;
  kind: SourceFile["kind"];
  inTestCode: boolean;
}

/** Lower sorts first: when capped, secrets-bearing files and app code win over tests. */
function priority(c: Candidate): number {
  if (c.kind === "env") return 0;
  if (c.kind === "config") return 1;
  return c.inTestCode ? 3 : 2;
}

export async function collectFiles(root: string, opts: CollectOptions = {}): Promise<CollectResult> {
  const maxFiles = opts.maxFiles ?? DEFAULTS.maxFiles;
  const maxTotalBytes = opts.maxTotalBytes ?? DEFAULTS.maxTotalBytes;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULTS.maxFileBytes;
  const rootReal = await realpath(root);

  let skipped = 0;
  let truncated = false;
  let entries = 0;
  const candidates: Candidate[] = [];
  const stack: string[] = [""];

  walk: while (stack.length > 0) {
    opts.signal?.throwIfAborted();
    const relDir = stack.pop() as string;
    let dirents;
    try {
      dirents = await readdir(path.join(rootReal, relDir), { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of dirents) {
      if (++entries > DEFAULTS.maxEntries) {
        truncated = true;
        break walk;
      }
      const rel = relDir ? `${relDir}/${d.name}` : d.name;
      const abs = path.join(rootReal, rel);
      // lstat, not stat: a symlink is reported as a symlink and never followed.
      const st = await lstat(abs).catch(() => null);
      if (!st || st.isSymbolicLink()) {
        skipped++;
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) stack.push(rel);
        continue;
      }
      if (!st.isFile()) {
        skipped++;
        continue;
      }
      const kind = classifyPath(rel, st.size);
      if (!kind || st.size > maxFileBytes) {
        skipped++;
        continue;
      }
      candidates.push({ rel, abs, size: st.size, kind, inTestCode: isTestPath(rel) || (kind === "env" && isTestEnv(rel)) });
    }
  }

  candidates.sort((a, b) => priority(a) - priority(b) || (a.rel < b.rel ? -1 : 1));

  const files: SourceFile[] = [];
  let totalBytes = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (files.length >= maxFiles || totalBytes + c.size > maxTotalBytes) {
      truncated = true;
      skipped += candidates.length - i;
      break;
    }
    if (i % 100 === 0) opts.signal?.throwIfAborted();
    const content = await readTextFile(c.abs, maxFileBytes);
    if (content === null || (c.kind === "code" && looksMinified(content))) {
      skipped++;
      continue;
    }
    totalBytes += c.size;
    files.push({ path: c.rel, abs: c.abs, content, inTestCode: c.inTestCode, kind: c.kind });
  }

  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, skipped, truncated, totalBytes };
}

const MARKUP_EXT = new Set([".html", ".htm", ".ejs", ".hbs", ".handlebars", ".mustache", ".pug", ".jade", ".njk", ".swig", ".liquid", ".vue", ".svelte", ".astro"]);
const MARKUP_LIMITS = { files: 500, totalBytes: 4 * 1024 * 1024, fileBytes: 256 * 1024, entries: 50_000 };

/**
 * Page templates, which the detectors don't scan. Only read to find the links a redirect fix
 * would break. Same safety rules as collectFiles: no symlinks, skip-lists, hard caps.
 */
export async function collectMarkup(root: string, signal?: AbortSignal): Promise<{ path: string; content: string }[]> {
  const rootReal = await realpath(root);
  const out: { path: string; content: string }[] = [];
  let entries = 0;
  let bytes = 0;
  const stack: string[] = [""];
  while (stack.length > 0) {
    signal?.throwIfAborted();
    const relDir = stack.pop() as string;
    const dirents = await readdir(path.join(rootReal, relDir), { withFileTypes: true }).catch(() => []);
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of dirents) {
      if (++entries > MARKUP_LIMITS.entries || out.length >= MARKUP_LIMITS.files) return out;
      const rel = relDir ? `${relDir}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) stack.push(rel);
        continue;
      }
      if (!d.isFile() || !MARKUP_EXT.has(path.posix.extname(d.name.toLowerCase())) || isTestPath(rel)) continue;
      const content = await readTextFile(path.join(rootReal, rel), MARKUP_LIMITS.fileBytes);
      if (content === null) continue;
      if (bytes + content.length > MARKUP_LIMITS.totalBytes) return out;
      bytes += content.length;
      out.push({ path: rel, content });
    }
  }
  return out;
}

/** Reads a regular file as UTF-8; null for binary (NUL byte), oversize or unreadable files. */
async function readTextFile(abs: string, maxBytes: number): Promise<string | null> {
  let fh;
  try {
    // O_NOFOLLOW: refuse if the path was swapped for a symlink after the walk.
    fh = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = await fh.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await fh.read(buf, 0, st.size, 0);
    const data = buf.subarray(0, bytesRead);
    if (data.subarray(0, 8000).includes(0)) return null;
    let text = data.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return text;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}
