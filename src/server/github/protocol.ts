/**
 * Wire format of POST /api/fix-pr. No Node imports: the browser may import these types.
 *
 * Request (JSON, at most FIX_PR_LIMITS.maxBodyBytes):
 *   { "repo": string, "commit"?: string, "patches": Patch[], "token": string, "title"?: string }
 *   Each patch may also carry an optional "ruleId" (a rule id from the catalog), used only to
 *   name the rule in the pull request description.
 *
 * Success: 200 { "url": string, "branch": string, "number": number }
 * Failure: 4xx/5xx { "code": FixPrErrorCode, "message": string, "retryAfter"?: number }
 */

export type FixPrErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "github_error"
  | "internal";

export const FIX_PR_STATUS: Record<FixPrErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  github_error: 502,
  internal: 500,
};

export interface FixPrSuccess {
  url: string;
  branch: string;
  number: number;
}

export interface FixPrErrorBody {
  code: FixPrErrorCode;
  message: string;
  /** Seconds to wait before trying again (rate_limited only). */
  retryAfter?: number;
}

/** Limits shared by the API and the UI, so the UI can explain them. */
export const FIX_PR_LIMITS = {
  maxBodyBytes: 256 * 1024,
  maxPatches: 50,
  /** UTF-8 bytes, for each of `before` and `after`. */
  maxPatchTextBytes: 20 * 1024,
  maxDiffBytes: 64 * 1024,
  maxSummaryChars: 1000,
  maxFollowUps: 20,
  maxFollowUpChars: 500,
  maxPathChars: 400,
  maxTitleChars: 200,
  /** Files larger than this on GitHub are not patched. */
  maxFileBytes: 1024 * 1024,
  /** Pull requests opened per client per window. */
  prsPerWindow: 5,
  /** Pull requests opened per window across all clients. */
  globalPrsPerWindow: 60,
  windowMs: 60 * 60 * 1000,
  /** Any POST per client per 10 minutes, including invalid ones. */
  requestsPer10Min: 30,
  maxConcurrent: 4,
  githubCallTimeoutMs: 15_000,
  overallTimeoutMs: 60_000,
} as const;
