import type { Finding, Patch } from "../../src/engine/types";

export const FAKE_KEY = ["sk", "test", "SHIPCHECKFAKEKEY0123456789abcdefXYZ"].join("-"); // assembled: not a real key

export function makeFinding(overrides: Partial<Finding> = {}): Finding {
  const code = [
    'app.get("/user", (req, res) => {',
    '  db.query("SELECT * FROM users WHERE id = " + req.query.id, (err, rows) => res.json(rows));',
    "});",
  ].join("\n");
  return {
    id: "abc123def456",
    ruleId: "inject.sql",
    severity: "high",
    title: "SQL injection",
    file: "src/routes/user.js",
    line: 11,
    snippet: [{ n: 11, text: code.split("\n")[1], hit: true }],
    inTestCode: false,
    confidence: "high",
    context: { startLine: 10, endLine: 12, code },
    fixPrompt: "Use a parameterised query in src/routes/user.js line 11.",
    ...overrides,
  };
}

export const FIXED_CODE = [
  'app.get("/user", (req, res) => {',
  '  db.query("SELECT * FROM users WHERE id = ?", [req.query.id], (err, rows) => res.json(rows));',
  "});",
].join("\n");

export function fakePatch(finding: Finding, after: string, verified: boolean, extra: Partial<Patch> = {}): Patch {
  return {
    findingId: finding.id,
    file: finding.file,
    source: "ai",
    startLine: finding.context!.startLine,
    endLine: finding.context!.endLine,
    before: finding.context!.code,
    after,
    diff: "--- a\n+++ b\n",
    summary: "Uses a parameterised query.",
    followUps: [],
    verification: { parses: verified, findingGone: verified, newFindings: 0, verified },
    ...extra,
  };
}

export interface Call {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: string };
}

type Responder = (call: Call) => Response | Promise<Response>;

/** Replace globalThis.fetch; returns the recorded calls and a restore function. */
export function mockGlobalFetch(responder: Responder): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = { url: String(url), init: (init ?? {}) as Call["init"] };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = original) };
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

export function ollamaReply(content: string): Response {
  return jsonResponse({ model: "m", message: { role: "assistant", content }, done: true });
}

export function modelJson(explanation: string, replacement: string): string {
  return JSON.stringify({ explanation, replacement });
}

/** Set env vars for the duration of a test; returns a restore function. */
export function withEnv(vars: Record<string, string | undefined>): () => void {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

/** Capture everything written to console during fn. */
export async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; output: string }> {
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = methods.map((m) => console[m]);
  let output = "";
  for (const m of methods) console[m] = (...args: unknown[]) => void (output += args.map(String).join(" ") + "\n");
  try {
    const result = await fn();
    return { result, output };
  } finally {
    methods.forEach((m, i) => (console[m] = saved[i]));
  }
}
