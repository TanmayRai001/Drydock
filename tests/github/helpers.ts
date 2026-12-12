/**
 * A fake GitHub REST API for Fix PR tests. It records every call and serves an in-memory
 * repository. Real GitHub is never contacted.
 */
import { createHash } from "node:crypto";
import type { Patch } from "../../src/engine/types";

// Assembled at run time so no token-shaped literal lives in the repository.
export const TOKEN = ["github", "pat", "11TESTONLY", "Z".repeat(60)].join("_");

export interface Call {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  redirect?: RequestRedirect;
}

export interface FakeFile {
  content: string;
  mode?: string;
  type?: "blob" | "commit";
}

export interface Override {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface FakeOptions {
  owner?: string;
  repo?: string;
  defaultBranch?: string;
  push?: boolean;
  archived?: boolean;
  files?: Record<string, FakeFile | string>;
  /** Keyed by "METHOD /path-without-/repos/o/r" (query string excluded), e.g. "POST /pulls". */
  fail?: Record<string, Override | ((call: Call, n: number) => Override | undefined)>;
}

export const HEAD = "a".repeat(40);
export const TREE = "b".repeat(40);
const sha = (s: string) => createHash("sha1").update(s).digest("hex");

export function fakeGitHub(opts: FakeOptions = {}) {
  const owner = opts.owner ?? "acme";
  const repo = opts.repo ?? "app";
  const branch = opts.defaultBranch ?? "main";
  const files = new Map<string, FakeFile>();
  for (const [p, f] of Object.entries(opts.files ?? {})) files.set(p, typeof f === "string" ? { content: f } : f);
  const calls: Call[] = [];
  const blobs = new Map<string, string>();
  const counts = new Map<string, number>();

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const u = new URL(url);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const method = (init.method ?? "GET").toUpperCase();
    const call: Call = { method, url, path: u.pathname + u.search, headers, body, redirect: init.redirect };
    calls.push(call);

    const prefix = `/repos/${owner}/${repo}`;
    const rel = u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) : u.pathname;
    const key = `${method} ${rel}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const ov = opts.fail?.[key];
    const forced = typeof ov === "function" ? ov(call, n) : ov;
    if (forced) return json(forced.status, forced.body, forced.headers);

    if (method === "GET" && rel === "") {
      return json(200, { full_name: `${owner}/${repo}`, default_branch: branch, archived: opts.archived ?? false, permissions: { admin: false, push: opts.push ?? true, pull: true } });
    }
    if (method === "GET" && rel === `/git/ref/heads/${branch}`) return json(200, { ref: `refs/heads/${branch}`, object: { sha: HEAD, type: "commit" } });
    if (method === "GET" && rel === `/git/commits/${HEAD}`) return json(200, { sha: HEAD, tree: { sha: TREE } });
    if (method === "GET" && rel === `/git/trees/${TREE}` && u.searchParams.get("recursive") === "1") {
      const tree = [...files].map(([path, f]) => ({
        path,
        mode: f.mode ?? "100644",
        type: f.type ?? "blob",
        sha: sha(f.content),
        size: Buffer.byteLength(f.content),
      }));
      return json(200, { sha: TREE, tree, truncated: false });
    }
    if (method === "GET" && rel.startsWith("/contents/")) {
      const p = rel.slice("/contents/".length).split("/").map(decodeURIComponent).join("/");
      const f = files.get(p);
      if (!f || u.searchParams.get("ref") !== HEAD) return json(404, { message: "Not Found" });
      return json(200, { type: "file", encoding: "base64", size: Buffer.byteLength(f.content), content: Buffer.from(f.content).toString("base64").replace(/(.{60})/g, "$1\n") });
    }
    if (method === "POST" && rel === "/git/blobs") {
      const b = body as { content: string };
      const s = sha("blob:" + b.content);
      blobs.set(s, b.content);
      return json(201, { sha: s, url: "" });
    }
    if (method === "POST" && rel === "/git/trees") return json(201, { sha: "c".repeat(40) });
    if (method === "POST" && rel === "/git/commits") return json(201, { sha: "d".repeat(40) });
    if (method === "POST" && rel === "/git/refs") return json(201, { ref: (body as { ref: string }).ref, object: { sha: "d".repeat(40) } });
    if (method === "POST" && rel === "/pulls") return json(201, { number: 42, html_url: `https://github.com/${owner}/${repo}/pull/42` });
    if (method === "DELETE" && rel.startsWith("/git/refs/heads/")) return new Response(null, { status: 204 });
    return json(404, { message: "Not Found (fake)" });
  };

  return {
    fetch,
    calls,
    blobs,
    /** Calls as "METHOD /path" with the repo prefix removed, for readable assertions. */
    seq: () => calls.map((c) => `${c.method} ${c.path.replace(`/repos/${owner}/${repo}`, "")}`),
    writes: () => calls.filter((c) => c.method !== "GET"),
  };
}

let seqId = 0;

export function makePatch(over: Partial<Patch> & { ruleId?: string } = {}): Patch & { ruleId?: string } {
  const before = over.before ?? "const q = `SELECT * FROM users WHERE id = ${req.query.id}`;";
  const after = over.after ?? "const q = \"SELECT * FROM users WHERE id = $1\";";
  const startLine = over.startLine ?? 2;
  const endLine = over.endLine ?? startLine + before.split("\n").length - 1;
  return {
    findingId: over.findingId ?? `f${++seqId}`,
    file: over.file ?? "src/db.ts",
    source: over.source ?? "rule",
    startLine,
    endLine,
    before,
    after,
    diff: over.diff ?? "--- a/src/db.ts\n+++ b/src/db.ts\n",
    summary: over.summary ?? "Use a parameterised query instead of building SQL from user input.",
    followUps: over.followUps ?? [],
    verification: over.verification ?? { parses: true, findingGone: true, newFindings: 0, verified: true },
    ...(over.ruleId ? { ruleId: over.ruleId } : {}),
  };
}

export function requestBody(over: Record<string, unknown> = {}) {
  return { repo: "https://github.com/acme/app", token: TOKEN, patches: [makePatch()], ...over };
}

let ipCounter = 0;

export function jsonRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/fix-pr", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export function b64decode(s: string): string {
  return Buffer.from(s, "base64").toString("utf8");
}
