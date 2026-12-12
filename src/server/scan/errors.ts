import type { ErrorEvent, ScanErrorCode } from "./protocol";

/** User-facing copy for every error code. Never includes paths, stack traces or raw engine messages. */
export const ERROR_MESSAGES: Record<ScanErrorCode, string> = {
  bad_request: "The request could not be read. Send JSON like {\"target\": \"https://github.com/owner/repo\"}.",
  invalid_url: "That doesn't look like a public GitHub repository URL. Use https://github.com/owner/repo.",
  not_found: "We couldn't find that repository. Check the URL, and make sure the repository is public.",
  too_large: "This repository is larger than the hosted scanner allows. Try a smaller repository, or run Shipcheck locally.",
  timeout: "The scan took longer than two minutes and was stopped. Large repositories can hit this limit; local mode has no limit.",
  rate_limited: "You've started several scans in a short time. Please wait a few minutes before scanning again.",
  busy: "The scanner is busy with other scans right now. Please try again in a minute.",
  internal: "Something went wrong on our side while scanning. Please try again.",
};

const CODES = new Set<string>(Object.keys(ERROR_MESSAGES));

export function errorEvent(code: ScanErrorCode, retryAfter?: number, message?: string): ErrorEvent {
  const e: ErrorEvent = { type: "error", code, message: message ?? ERROR_MESSAGES[code] };
  if (retryAfter) e.retryAfter = retryAfter;
  return e;
}

/** The engine's ShipcheckError codes (src/engine/fetch.ts), mapped onto the API vocabulary. */
const ENGINE_CODES: Record<string, { code: ScanErrorCode; message?: string }> = {
  "invalid-target": { code: "invalid_url" },
  "local-not-allowed": { code: "invalid_url" },
  "not-found": { code: "not_found" },
  timeout: { code: "timeout" },
  "too-large": { code: "too_large" },
  network: { code: "internal", message: "We couldn't reach GitHub to download the repository. Please try again in a moment." },
  "clone-failed": { code: "internal", message: "GitHub didn't let us download this repository. Check that it is public and try again." },
};

export interface Classified {
  code: ScanErrorCode;
  /** Our own copy for this case, when it differs from the default for the code. */
  message?: string;
}

/**
 * Map anything the engine throws to a code. Engine errors carry a `code`; anything else
 * falls back to conservative heuristics on the name and message. The raw message is never
 * sent to the client.
 */
export function classifyError(err: unknown, timedOut: boolean): Classified {
  if (timedOut) return { code: "timeout" };
  if (!err || typeof err !== "object") return { code: "internal" };
  const e = err as { code?: unknown; name?: unknown; message?: unknown; status?: unknown };
  if (typeof e.code === "string") {
    if (ENGINE_CODES[e.code]) return ENGINE_CODES[e.code];
    if (CODES.has(e.code)) return { code: e.code as ScanErrorCode };
  }
  if (e.name === "TimeoutError") return { code: "timeout" };

  const msg = typeof e.message === "string" ? e.message.toLowerCase() : "";
  if (e.status === 404 || /not found|does not exist|could not read from remote/.test(msg)) return { code: "not_found" };
  if (/too (large|big|many)|exceeds|size limit/.test(msg)) return { code: "too_large" };
  if (/timed? ?out|timeout/.test(msg)) return { code: "timeout" };
  return { code: "internal" };
}
