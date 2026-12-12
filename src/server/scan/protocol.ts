import type { ScanResult, ScanStage } from "@/engine/types";

/**
 * Wire format of POST /api/scan.
 *
 * The response body is NDJSON: one JSON object per line.
 *   {"type":"progress","stage":"clone","detail":"..."}   zero or more
 *   {"type":"result","result":{...ScanResult}}           exactly one on success, last line
 *   {"type":"error","code":"timeout","message":"..."}    exactly one on failure, last line
 *
 * Errors found before the scan starts (bad body, rate limit, busy) are sent with a
 * non-2xx status and a body that is a single error line, so clients can parse every
 * response the same way.
 *
 * This file must stay free of Node imports: the browser imports its types and constants.
 */

export type ScanErrorCode =
  | "bad_request"
  | "invalid_url"
  | "not_found"
  | "too_large"
  | "timeout"
  | "rate_limited"
  | "busy"
  | "internal";

export interface ProgressEvent {
  type: "progress";
  stage: ScanStage;
  detail?: string;
}

export interface ResultEvent {
  type: "result";
  result: ScanResult;
}

export interface ErrorEvent {
  type: "error";
  code: ScanErrorCode;
  message: string;
  /** Seconds the client should wait before trying again (rate_limited, busy). */
  retryAfter?: number;
}

export type ScanEvent = ProgressEvent | ResultEvent | ErrorEvent;

export const SCAN_STAGES: ScanStage[] = ["validate", "clone", "files", "secrets", "history", "code", "score", "done"];

/** Limits shared by the API and the form, so the UI can explain them. */
export const LIMITS = {
  maxBodyBytes: 2048,
  maxTargetChars: 300,
  scansPerWindow: 5,
  /**
   * Scans per window across all callers. The per-caller key comes from X-Forwarded-For, which a
   * client can forge when no proxy overwrites it; this cap bounds the total either way.
   */
  globalScansPerWindow: 60,
  windowMs: 10 * 60 * 1000,
  maxConcurrentScans: 2,
  maxQueued: 4,
  queueWaitMs: 30_000,
  scanTimeoutMs: 120_000,
} as const;
