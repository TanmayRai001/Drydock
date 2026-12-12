import type { FixPrErrorCode } from "./protocol";

/** An error with a code and a user-facing message that is safe to return to the client. */
export class FixPrError extends Error {
  readonly code: FixPrErrorCode;
  readonly retryAfter?: number;

  constructor(code: FixPrErrorCode, message: string, retryAfter?: number) {
    super(message);
    this.name = "FixPrError";
    this.code = code;
    if (retryAfter) this.retryAfter = retryAfter;
  }
}

// Shapes of GitHub credentials, so a token is scrubbed even if it is not the one we were given
// (for example echoed back in another form). Classic, OAuth, user-to-server, server-to-server,
// refresh and fine-grained tokens.
const TOKEN_SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{20,255}|github_pat_[A-Za-z0-9_]{20,255})\b/g;

/**
 * Remove `token` (and anything shaped like a GitHub token) from text that may reach a client
 * or a log line, strip control characters and cap the length.
 */
export function scrub(text: string, token?: string, max = 300): string {
  let s = String(text);
  if (token) s = s.split(token).join("[token]");
  s = s.replace(TOKEN_SHAPES, "[token]");
  s = s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
