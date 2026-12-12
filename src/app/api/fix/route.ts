import { readAiPolicy, runAiFix } from "@/engine/llm";
import { AiError } from "@/engine/llm/errors";
import { scrubSecrets } from "@/engine/llm/scrub";
import { FIX_LIMITS, FIX_MESSAGES, FIX_STATUS, type FixErrorCode, type FixResponse } from "@/server/fix/protocol";
import { readFixBody } from "@/server/fix/validate";
import { clientKey } from "@/server/scan/client-key";
import { ScanSlots, SlidingWindowLimiter } from "@/server/scan/limits";

// POST handlers are never prerendered. Route segment `runtime`/`dynamic` exports are not allowed
// with Cache Components; route handlers run on Node.js, which the AI layer needs (node:https).
// Local models are slow: the provider timeout is 90 s by default, plus a short queue.
export const maxDuration = 150;

// Process-wide limits (in-memory, like /api/scan).
const requestLimiter = new SlidingWindowLimiter(FIX_LIMITS.requestsPerWindow, FIX_LIMITS.windowMs);
const fixLimiter = new SlidingWindowLimiter(FIX_LIMITS.fixesPerWindow, FIX_LIMITS.windowMs);
const globalFixLimiter = new SlidingWindowLimiter(FIX_LIMITS.globalFixesPerWindow, FIX_LIMITS.windowMs);
// One local GPU: run Ollama requests one at a time with a short queue. Remote calls get more room.
const ollamaSlots = new ScanSlots(1, 3);
const remoteSlots = new ScanSlots(8, 16);
const OLLAMA_QUEUE_MS = 45_000;
const REMOTE_QUEUE_MS = 15_000;

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Type": "application/json; charset=utf-8",
} as const;

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...extra } });
}

function fail(code: FixErrorCode, message?: string, retryAfter?: number, status = FIX_STATUS[code]): Response {
  return json(status, { code, message: message ?? FIX_MESSAGES[code] }, retryAfter ? { "Retry-After": String(retryAfter) } : {});
}

export async function POST(request: Request): Promise<Response> {
  // Browsers tag cross-site requests; no other site may spend a user's key or our GPU.
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail("bad_request", "Cross-site requests are not allowed.", undefined, 403);

  const key = clientKey(request.headers);
  const reqWait = requestLimiter.take(key);
  if (reqWait) return fail("rate_limited", undefined, reqWait);

  const body = await readFixBody(request);
  if (!body.ok) return fail("bad_request", body.reason, undefined, body.status);
  const { finding, provider } = body;
  const apiKey = provider.apiKey;

  try {
    if (provider.provider === "none") {
      const result = await runAiFix(finding, provider, request.signal);
      return json(200, result satisfies FixResponse);
    }

    const policy = readAiPolicy();
    const fixWait = fixLimiter.take(key);
    if (fixWait) return fail("rate_limited", undefined, fixWait);
    const globalWait = globalFixLimiter.take("*");
    if (globalWait) return fail("rate_limited", "The AI fixer is busy right now. Please try again in a few minutes.", globalWait);

    const local = provider.provider === "ollama";
    const slots = local ? ollamaSlots : remoteSlots;
    const release = await slots.acquire(local ? OLLAMA_QUEUE_MS : REMOTE_QUEUE_MS, request.signal);
    if (!release) {
      if (request.signal.aborted) return fail("bad_request", "The request was cancelled.");
      return fail("rate_limited", local ? "The local model is busy with another request. Try again in a minute." : "The AI fixer is busy. Try again in a minute.", 30);
    }
    try {
      const result = await runAiFix(finding, provider, request.signal, policy);
      return json(200, result satisfies FixResponse);
    } finally {
      release();
    }
  } catch (err) {
    if (err instanceof AiError) {
      switch (err.code) {
        case "bad_request":
        case "provider_not_allowed":
        case "provider_error":
        case "timeout":
          return fail(err.code, scrubSecrets(err.message, [apiKey]));
        case "aborted":
          return fail("bad_request", "The request was cancelled.");
        default:
          break;
      }
    }
    // Log the shape only: never the body, the finding, the key or a provider message.
    const name = err instanceof Error ? err.name : typeof err;
    console.error(`[fix] internal error: ${scrubSecrets(String(name), [apiKey]).slice(0, 60)}`);
    return fail("internal");
  }
}
