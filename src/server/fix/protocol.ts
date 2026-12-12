/**
 * Wire format of POST /api/fix and GET /api/ai-status. Free of Node imports, so the browser can
 * import these types and constants.
 *
 * POST /api/fix   body: { "finding": Finding, "provider": ProviderConfig }   (at most 32 KB)
 *   200 { "explanation": string | null, "patch": Patch | null, "note"?: string }
 *   4xx/5xx { "code": FixErrorCode, "message": string }   (429 also sends Retry-After)
 *
 * GET /api/ai-status
 *   200 { "ollama": { "enabled": boolean, "baseUrl"?: string, "models"?: string[] }, "byoKey": boolean }
 *   `models` is omitted when Ollama is enabled but can't be reached, and [] when it has no models.
 */
import type { Patch } from "@/engine/types";

export type FixErrorCode = "bad_request" | "provider_not_allowed" | "provider_error" | "rate_limited" | "timeout" | "internal";

export interface FixError {
  code: FixErrorCode;
  message: string;
}

export interface FixResponse {
  explanation: string | null;
  patch: Patch | null;
  note?: string;
}

export interface AiStatus {
  ollama: { enabled: boolean; baseUrl?: string; models?: string[] };
  byoKey: boolean;
}

export const FIX_STATUS: Record<FixErrorCode, number> = {
  bad_request: 400,
  provider_not_allowed: 403,
  provider_error: 502,
  rate_limited: 429,
  timeout: 504,
  internal: 500,
};

export const FIX_LIMITS = {
  maxBodyBytes: 32 * 1024,
  /** AI fix requests that reach a provider, per client. */
  fixesPerWindow: 20,
  /** Any POST /api/fix, including invalid ones, per client. */
  requestsPerWindow: 60,
  /** All clients together. */
  globalFixesPerWindow: 300,
  windowMs: 10 * 60 * 1000,
} as const;

export const FIX_MESSAGES: Record<FixErrorCode, string> = {
  bad_request: "The request could not be read.",
  provider_not_allowed: "This server doesn't allow that AI provider.",
  provider_error: "The AI provider returned an error.",
  rate_limited: "You've asked for several AI fixes in a short time. Please wait a few minutes and try again.",
  timeout: "The AI provider took too long to answer.",
  internal: "Something went wrong on our side. Please try again.",
};
