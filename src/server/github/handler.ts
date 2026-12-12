import { clientKey } from "@/server/scan/client-key";
import { ScanSlots, SlidingWindowLimiter } from "@/server/scan/limits";
import { readJsonBody } from "./body";
import { FixPrError, scrub } from "./errors";
import { createFixPr, type FixPrDeps } from "./fix-pr";
import { FIX_PR_LIMITS, FIX_PR_STATUS, type FixPrErrorBody, type FixPrErrorCode } from "./protocol";
import { validateFixPrBody } from "./validate";

/**
 * POST /api/fix-pr, as a factory so tests can inject fetch, clocks and fresh limiters.
 * The route file creates one handler per process.
 *
 * The token in the body is used for this one request: it is passed to the GitHub client and
 * nowhere else. It is never logged, stored or echoed, and is scrubbed from any error text.
 */

export interface FixPrHandlerOptions extends Omit<FixPrDeps, "signal"> {
  limits?: Partial<Record<"prsPerWindow" | "globalPrsPerWindow" | "requestsPer10Min" | "maxConcurrent", number>>;
}

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Type": "application/json; charset=utf-8",
} as const;

export function jsonResponse(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...extra } });
}

function errorResponse(code: FixPrErrorCode, message: string, opts: { status?: number; retryAfter?: number } = {}): Response {
  const body: FixPrErrorBody = { code, message };
  const extra: Record<string, string> = {};
  if (opts.retryAfter) {
    body.retryAfter = opts.retryAfter;
    extra["Retry-After"] = String(opts.retryAfter);
  }
  return jsonResponse(opts.status ?? FIX_PR_STATUS[code], body, extra);
}

const RATE_MESSAGE = "You've opened several pull requests in a short time. Please wait before opening another.";

export function createFixPrHandler(options: FixPrHandlerOptions = {}) {
  const lim: Record<"prsPerWindow" | "globalPrsPerWindow" | "requestsPer10Min" | "maxConcurrent", number> = { ...FIX_PR_LIMITS, ...options.limits };
  const requestLimiter = new SlidingWindowLimiter(lim.requestsPer10Min, 10 * 60 * 1000);
  const prLimiter = new SlidingWindowLimiter(lim.prsPerWindow, FIX_PR_LIMITS.windowMs);
  const globalLimiter = new SlidingWindowLimiter(lim.globalPrsPerWindow, FIX_PR_LIMITS.windowMs);
  const slots = new ScanSlots(lim.maxConcurrent, 0);

  return async function POST(request: Request): Promise<Response> {
    // Browsers tag cross-site requests; nobody else's page should drive this endpoint.
    if (request.headers.get("sec-fetch-site") === "cross-site") {
      return errorResponse("forbidden", "Cross-site requests are not allowed.");
    }

    const key = clientKey(request.headers);
    const reqWait = requestLimiter.take(key);
    if (reqWait) return errorResponse("rate_limited", RATE_MESSAGE, { retryAfter: reqWait });

    const body = await readJsonBody(request);
    if (!body.ok) return errorResponse("bad_request", body.message, { status: body.status });

    const valid = validateFixPrBody(body.data);
    if (!valid.ok) return errorResponse("bad_request", valid.message);
    const input = valid.input;

    const prWait = prLimiter.take(key);
    if (prWait) return errorResponse("rate_limited", RATE_MESSAGE, { retryAfter: prWait });
    const globalWait = globalLimiter.take("*");
    if (globalWait) {
      return errorResponse("rate_limited", "Shipcheck has opened many pull requests in the last hour. Please try again later.", { retryAfter: globalWait });
    }

    const release = await slots.acquire(0, request.signal);
    if (!release) return errorResponse("rate_limited", "Shipcheck is opening other pull requests right now. Please try again in a minute.", { retryAfter: 30 });

    const started = Date.now();
    try {
      const result = await createFixPr(input, { fetch: options.fetch, now: options.now, callTimeoutMs: options.callTimeoutMs, overallTimeoutMs: options.overallTimeoutMs, recheck: options.recheck });
      return jsonResponse(200, result);
    } catch (err) {
      if (err instanceof FixPrError) {
        return errorResponse(err.code, scrub(err.message, input.token, 600), { retryAfter: err.retryAfter });
      }
      // Log the failure shape only: never the body, never the token.
      const e = err as { name?: unknown; message?: unknown } | undefined;
      console.error(`[fix-pr] internal error after ${Date.now() - started}ms: ${scrub(String(e?.name ?? "Error"), input.token, 60)}: ${scrub(String(e?.message ?? ""), input.token, 200)}`);
      return errorResponse("internal", "Something went wrong on our side while opening the pull request. Please try again.");
    } finally {
      release();
    }
  };
}
