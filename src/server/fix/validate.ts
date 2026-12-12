/**
 * Read and validate the body of POST /api/fix. The finding comes from the browser, so it is
 * rebuilt field by field into a fresh object: unknown fields (an existing `patch`, `commit`, ...)
 * are dropped, every string is capped, and the rule id must be one the engine knows.
 *
 * Validation messages never echo submitted values (the body carries an API key).
 */
import type { ProviderConfig, ProviderId } from "@/engine/llm";
import { RULES } from "@/engine/rules/catalog";
import { SEVERITY_ORDER, type CodeContext, type Finding, type FlowStep, type Severity, type SnippetLine } from "@/engine/types";
import { FIX_LIMITS } from "./protocol";

export type FixBody = { ok: true; finding: Finding; provider: ProviderConfig } | { ok: false; status: 400 | 413 | 415; reason: string };

class Invalid extends Error {}

const PROVIDERS: ProviderId[] = ["none", "ollama", "anthropic", "openai-compatible"];
const CONTROL_EXCEPT_WS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function obj(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Invalid(`"${name}" must be an object.`);
  return v as Record<string, unknown>;
}

function str(v: unknown, name: string, max: number, opts: { optional?: boolean; multiline?: boolean } = {}): string | undefined {
  if (v === undefined || v === null) {
    if (opts.optional) return undefined;
    throw new Invalid(`"${name}" is required.`);
  }
  if (typeof v !== "string") throw new Invalid(`"${name}" must be a string.`);
  if (v.length > max) throw new Invalid(`"${name}" must be at most ${max} characters.`);
  if (!opts.multiline && /[\r\n]/.test(v)) throw new Invalid(`"${name}" must be a single line.`);
  if (CONTROL_EXCEPT_WS.test(v)) throw new Invalid(`"${name}" contains control characters.`);
  return v;
}

function int(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Invalid(`"${name}" must be a whole number between ${min} and ${max}.`);
  return v;
}

function sanitizeContext(v: unknown): CodeContext | undefined {
  if (v === undefined || v === null) return undefined;
  const c = obj(v, "finding.context");
  const startLine = int(c.startLine, "finding.context.startLine", 1, 10_000_000);
  const endLine = int(c.endLine, "finding.context.endLine", startLine, startLine + 400);
  const code = str(c.code, "finding.context.code", 8000, { multiline: true })!;
  const lines = code.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").length;
  if (Math.abs(lines - (endLine - startLine + 1)) > 1) throw new Invalid('"finding.context" line range doesn\'t match its code.');
  return { startLine, endLine, code };
}

function sanitizeSnippet(v: unknown): SnippetLine[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 60) throw new Invalid('"finding.snippet" must be an array of at most 60 lines.');
  return v.map((raw, i) => {
    const l = obj(raw, `finding.snippet[${i}]`);
    return { n: int(l.n, "finding.snippet.n", 0, 10_000_000), text: str(l.text, "finding.snippet.text", 600)!, hit: l.hit === true };
  });
}

function sanitizeFlow(v: unknown): FlowStep[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 20) throw new Invalid('"finding.flow" must be an array of at most 20 steps.');
  return v.map((raw, i) => {
    const s = obj(raw, `finding.flow[${i}]`);
    const kind = s.kind;
    if (kind !== "source" && kind !== "pass" && kind !== "sink") throw new Invalid('"finding.flow.kind" is invalid.');
    return { kind, label: str(s.label, "finding.flow.label", 300)!, line: int(s.line, "finding.flow.line", 0, 10_000_000), code: str(s.code, "finding.flow.code", 600)! };
  });
}

export function sanitizeFinding(v: unknown): Finding {
  const f = obj(v, "finding");
  const id = str(f.id, "finding.id", 64)!;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Invalid('"finding.id" is invalid.');
  const ruleId = str(f.ruleId, "finding.ruleId", 64)!;
  if (!Object.prototype.hasOwnProperty.call(RULES, ruleId)) throw new Invalid('"finding.ruleId" is not a Shipcheck rule.');
  const severity = f.severity as Severity;
  if (!SEVERITY_ORDER.includes(severity)) throw new Invalid('"finding.severity" is invalid.');
  const confidence = f.confidence === "high" ? "high" : "medium";
  const out: Finding = {
    id,
    ruleId,
    severity,
    title: str(f.title, "finding.title", 300)!,
    file: str(f.file, "finding.file", 500)!,
    line: int(f.line, "finding.line", 0, 10_000_000),
    snippet: sanitizeSnippet(f.snippet),
    inTestCode: f.inTestCode === true,
    confidence,
  };
  const evidence = str(f.evidence, "finding.evidence", 600, { optional: true });
  if (evidence) out.evidence = evidence;
  const flow = sanitizeFlow(f.flow);
  if (flow) out.flow = flow;
  const context = sanitizeContext(f.context);
  if (context) out.context = context;
  const fixPrompt = str(f.fixPrompt, "finding.fixPrompt", 6000, { optional: true, multiline: true });
  if (fixPrompt) out.fixPrompt = fixPrompt;
  return out;
}

export function sanitizeProvider(v: unknown): ProviderConfig {
  const p = obj(v, "provider");
  const provider = p.provider as ProviderId;
  if (!PROVIDERS.includes(provider)) throw new Invalid('"provider.provider" must be one of none, ollama, anthropic, openai-compatible.');
  const out: ProviderConfig = { provider };
  const model = str(p.model, "provider.model", 128, { optional: true });
  if (model) out.model = model;
  // Deliberately generic messages: never describe what the key looked like.
  if (p.apiKey !== undefined && p.apiKey !== null && p.apiKey !== "") {
    if (typeof p.apiKey !== "string" || p.apiKey.length > 512) throw new Invalid('"provider.apiKey" must be a string of at most 512 characters.');
    out.apiKey = p.apiKey;
  }
  const baseUrl = str(p.baseUrl, "provider.baseUrl", 300, { optional: true });
  if (baseUrl) out.baseUrl = baseUrl;
  return out;
}

/** Read at most FIX_LIMITS.maxBodyBytes, whatever Content-Length claims. */
async function readCapped(request: Request, max: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return "\u0000"; // not UTF-8: JSON.parse rejects it
  }
}

export async function readFixBody(request: Request): Promise<FixBody> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { ok: false, status: 415, reason: "Content-Type must be application/json." };
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= FIX_LIMITS.maxBodyBytes)) return { ok: false, status: 413, reason: "Request body is too large." };

  let raw: string | null;
  try {
    raw = await readCapped(request, FIX_LIMITS.maxBodyBytes);
  } catch {
    return { ok: false, status: 400, reason: "The request body could not be read." };
  }
  if (raw === null) return { ok: false, status: 413, reason: "Request body is too large." };

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, reason: "Request body is not valid JSON." };
  }
  try {
    const body = obj(data, "body");
    return { ok: true, finding: sanitizeFinding(body.finding), provider: sanitizeProvider(body.provider) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, status: 400, reason: err.message };
    return { ok: false, status: 400, reason: "The request body is invalid." };
  }
}
