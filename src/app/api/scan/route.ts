import { scanTarget } from "@/engine/scan";
import type { ScanStage } from "@/engine/types";
import { readScanBody } from "@/server/scan/body";
import { clientKey } from "@/server/scan/client-key";
import { classifyError, errorEvent } from "@/server/scan/errors";
import { ScanSlots, SlidingWindowLimiter } from "@/server/scan/limits";
import { LIMITS, type ErrorEvent, type ScanEvent } from "@/server/scan/protocol";
import { validateTarget } from "@/server/scan/validate-target";

// POST handlers are never cached or prerendered. Cache Components is enabled in this app,
// which rules out the `runtime`/`dynamic` segment exports: route handlers run on Node.js.
export const maxDuration = 150;

// Process-wide limits. See src/server/scan/limits.ts.
const requestLimiter = new SlidingWindowLimiter(30, LIMITS.windowMs); // any POST, incl. bad input
const scanLimiter = new SlidingWindowLimiter(LIMITS.scansPerWindow, LIMITS.windowMs); // scans actually started
const globalScanLimiter = new SlidingWindowLimiter(LIMITS.globalScansPerWindow, LIMITS.windowMs); // all callers together
const slots = new ScanSlots(LIMITS.maxConcurrentScans, LIMITS.maxQueued);

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

function errorResponse(status: number, event: ErrorEvent): Response {
  const headers: Record<string, string> = { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8" };
  if (event.retryAfter) headers["Retry-After"] = String(event.retryAfter);
  return new Response(JSON.stringify(event) + "\n", { status, headers });
}

/** Engine progress details are free text; keep them short and strip anything that looks like a server path. */
function cleanDetail(detail: string | undefined): string | undefined {
  if (!detail) return undefined;
  const cleaned = detail
    .replace(/(^|[\s"'(=])(?:\/(?:tmp|var|private|home|root|Users|usr|opt|srv|mnt|etc|proc)\b|[A-Za-z]:\\)[^\s"')]*/g, "$1…")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 200) || undefined;
}

export async function POST(request: Request): Promise<Response> {
  // Browsers tag cross-site requests; nobody else's page should drive our scanner.
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return errorResponse(403, errorEvent("bad_request", undefined, "Cross-site requests are not allowed."));
  }

  const key = clientKey(request.headers);

  const reqWait = requestLimiter.take(key);
  if (reqWait) return errorResponse(429, errorEvent("rate_limited", reqWait));

  const body = await readScanBody(request);
  if (!body.ok) return errorResponse(body.status, errorEvent("bad_request", undefined, body.reason));

  const check = validateTarget(body.target, process.env.SHIPCHECK_ALLOW_LOCAL === "1");
  if (!check.ok) return errorResponse(400, errorEvent("invalid_url", undefined, check.reason));

  if (!slots.accepting) return errorResponse(503, errorEvent("busy", 60));

  const scanWait = scanLimiter.take(key);
  if (scanWait) return errorResponse(429, errorEvent("rate_limited", scanWait));
  const globalWait = globalScanLimiter.take("*");
  if (globalWait) return errorResponse(503, errorEvent("busy", globalWait));

  const target = check.target;
  const encoder = new TextEncoder();
  const abort = new AbortController();
  let timedOut = false;
  let closed = false;

  const onClientGone = () => abort.abort(new DOMException("Client disconnected", "AbortError"));
  request.signal.addEventListener("abort", onClientGone, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: ScanEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          closed = true;
        }
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed by the client */
        }
      };

      send({ type: "progress", stage: "validate" });
      if (slots.full) send({ type: "progress", stage: "validate", detail: "Waiting for a free scanner…" });

      const release = await slots.acquire(LIMITS.queueWaitMs, abort.signal);
      if (!release) {
        if (!abort.signal.aborted) send(errorEvent("busy", 60));
        request.signal.removeEventListener("abort", onClientGone);
        finish();
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        abort.abort(new DOMException("Scan timed out", "TimeoutError"));
      }, LIMITS.scanTimeoutMs);
      const started = Date.now();

      try {
        const result = await scanTarget(target, {
          signal: abort.signal,
          onProgress: (stage: ScanStage, detail?: string) => {
            if (!abort.signal.aborted) send({ type: "progress", stage, detail: cleanDetail(detail) });
          },
        });
        if (abort.signal.aborted) throw abort.signal.reason ?? new Error("aborted");
        send({ type: "result", result });
      } catch (err) {
        const clientGone = request.signal.aborted || (abort.signal.aborted && !timedOut);
        if (!clientGone) {
          const { code, message } = classifyError(err, timedOut);
          if (code === "internal") {
            // Log the failure shape only; never the result, never request bodies.
            const e = err as { name?: string; message?: string } | undefined;
            console.error(`[scan] internal error after ${Date.now() - started}ms: ${e?.name ?? "Error"}: ${String(e?.message ?? "").slice(0, 200)}`);
          }
          send(errorEvent(code, undefined, message));
        }
      } finally {
        clearTimeout(timer);
        release();
        request.signal.removeEventListener("abort", onClientGone);
        finish();
      }
    },
    cancel() {
      // The client stopped reading (navigated away, pressed Cancel): stop the scan.
      closed = true;
      onClientGone();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}
