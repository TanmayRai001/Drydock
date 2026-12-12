import type { ScanResult, ScanStage } from "@/engine/types";
import type { ErrorEvent, ScanErrorCode, ScanEvent } from "@/server/scan/protocol";
import { ERROR_MESSAGES } from "@/server/scan/errors";

export class ScanFailure extends Error {
  constructor(
    public readonly code: ScanErrorCode | "network",
    message: string,
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
}

function failureFrom(ev: ErrorEvent): ScanFailure {
  return new ScanFailure(ev.code, ev.message || ERROR_MESSAGES[ev.code] || ERROR_MESSAGES.internal, ev.retryAfter);
}

/**
 * POST /api/scan and read the NDJSON stream. Resolves with the result, rejects with a
 * ScanFailure, or with an AbortError when `signal` is aborted.
 */
export async function runScan(
  target: string,
  onProgress: (stage: ScanStage, detail?: string) => void,
  signal: AbortSignal,
): Promise<ScanResult> {
  let res: Response;
  try {
    res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target }),
      cache: "no-store",
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new ScanFailure("network", "We couldn't reach the scanner. Check your connection and try again.");
  }

  if (!res.body) throw new ScanFailure("internal", ERROR_MESSAGES.internal);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const out: { result?: ScanResult } = {};

  const handle = (line: string) => {
    if (!line.trim()) return;
    let ev: ScanEvent;
    try {
      ev = JSON.parse(line) as ScanEvent;
    } catch {
      throw new ScanFailure("internal", ERROR_MESSAGES.internal);
    }
    if (ev.type === "progress") onProgress(ev.stage, ev.detail);
    else if (ev.type === "result") out.result = ev.result;
    else if (ev.type === "error") {
      const retry = ev.retryAfter ?? (Number(res.headers.get("retry-after")) || undefined);
      throw failureFrom({ ...ev, retryAfter: retry });
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        handle(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    buffer += decoder.decode();
    handle(buffer);
  } catch (err) {
    if (signal.aborted) throw err;
    if (err instanceof ScanFailure) throw err;
    throw new ScanFailure("network", "The connection to the scanner dropped before the scan finished. Please try again.");
  } finally {
    reader.releaseLock();
  }

  // A non-2xx without a parsable error line (e.g. 405 from the platform) also lands here.
  if (!out.result) throw new ScanFailure("internal", ERROR_MESSAGES.internal);
  return out.result;
}
