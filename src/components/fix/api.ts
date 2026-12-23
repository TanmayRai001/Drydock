/**
 * Browser clients for the fix endpoints. Every failure becomes a FixApiError with a friendly
 * message; server messages are shown only as plain text and only when they are short.
 */
import type { Finding, Patch } from "@/engine/types";
import type { FixPrErrorCode } from "@/server/github/protocol";

export type { FixPrErrorCode };

export type ProviderId = "none" | "ollama" | "anthropic" | "openai-compatible";

export interface ProviderConfig {
  provider: ProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface AiStatus {
  ollama: { enabled: boolean; baseUrl?: string; models?: string[] };
  byoKey: boolean;
}

export interface AiFixResponse {
  explanation: string | null;
  patch: Patch | null;
  note?: string;
}

export interface FixPrResponse {
  url: string;
  branch: string;
  number: number;
}

export class FixApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 0,
    /** Seconds to wait before retrying, when the server says so. */
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
}

const AI_MESSAGES: Record<number, string> = {
  400: "The AI request wasn't accepted. Check the provider settings (model name and base URL) and try again.",
  403: "This Drydock server doesn't allow that provider or address. Try another provider or the local model.",
  429: "Too many AI requests for now. Wait a minute and try again.",
  502: "The AI provider returned an error. Check that the key and model name are right, then try again.",
  504: "The AI provider took too long to answer. Try again, or pick a faster model.",
  500: "Something went wrong while asking the AI. Please try again.",
};

export const PR_MESSAGES: Record<FixPrErrorCode, string> = {
  bad_request: "GitHub couldn't use these patches as sent. Re-scan the repository and try again.",
  unauthorized: "GitHub didn't accept that token. Check that you copied all of it and that it hasn't expired.",
  forbidden: "That token can't push to this repository. It needs Contents and Pull requests set to read and write for this repository, and you need push access.",
  not_found: "GitHub couldn't find the repository with that token. Make sure the token is allowed to access this repository.",
  conflict: "The file changed since the scan — re-scan and try again.",
  rate_limited: "GitHub is rate-limiting requests right now. Wait a few minutes and try again.",
  github_error: "GitHub returned an error while opening the pull request. Please try again.",
  internal: "Something went wrong while opening the pull request. Please try again.",
};

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function errorBody(body: unknown): { code?: string; message?: string; retryAfter?: number } {
  if (!body || typeof body !== "object") return {};
  const b = body as Record<string, unknown>;
  const retry = typeof b.retryAfter === "number" && Number.isFinite(b.retryAfter) && b.retryAfter > 0 ? Math.ceil(b.retryAfter) : undefined;
  const text = typeof b.message === "string" ? b.message.trim() : "";
  return { code: typeof b.code === "string" ? b.code : undefined, message: text && text.length <= 600 ? text : undefined, retryAfter: retry };
}

function retryAfterOf(res: Response, fromBody?: number): number | undefined {
  if (fromBody) return fromBody;
  const h = Number(res.headers.get("retry-after"));
  return Number.isFinite(h) && h > 0 ? Math.ceil(h) : undefined;
}

/** "Try again in about 3 minutes." */
export function waitText(seconds?: number): string {
  if (!seconds) return "";
  if (seconds < 90) return ` Try again in about ${seconds} seconds.`;
  return ` Try again in about ${Math.ceil(seconds / 60)} minutes.`;
}

async function post(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new FixApiError("network", "We couldn't reach the server. Check your connection and try again.");
  }
}

export async function fetchAiStatus(signal?: AbortSignal): Promise<AiStatus> {
  let res: Response;
  try {
    res = await fetch("/api/ai-status", { cache: "no-store", signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new FixApiError("network", "Couldn't check for a local model.");
  }
  const body = await readJson(res);
  if (!res.ok || !body || typeof body !== "object") throw new FixApiError("internal", "Couldn't check for a local model.", res.status);
  const b = body as Partial<AiStatus>;
  const models = Array.isArray(b.ollama?.models) ? b.ollama.models.filter((m): m is string => typeof m === "string").slice(0, 50) : [];
  return {
    ollama: { enabled: Boolean(b.ollama?.enabled), baseUrl: typeof b.ollama?.baseUrl === "string" ? b.ollama.baseUrl : undefined, models },
    byoKey: b.byoKey !== false,
  };
}

function isPatch(p: unknown): p is Patch {
  if (!p || typeof p !== "object") return false;
  const x = p as Record<string, unknown>;
  return (
    typeof x.file === "string" &&
    typeof x.before === "string" &&
    typeof x.after === "string" &&
    typeof x.startLine === "number" &&
    typeof x.endLine === "number" &&
    !!x.verification &&
    typeof x.verification === "object"
  );
}

export async function requestAiFix(finding: Finding, provider: ProviderConfig, signal?: AbortSignal): Promise<AiFixResponse> {
  // The finding's own patch isn't needed by the AI and only makes the request bigger.
  const { patch: _omit, ...rest } = finding;
  void _omit;
  const res = await post("/api/fix", { finding: rest, provider }, signal);
  const body = await readJson(res);
  if (!res.ok) {
    const { code, retryAfter } = errorBody(body);
    const wait = res.status === 429 ? retryAfterOf(res, retryAfter) : undefined;
    const base = res.status === 413 ? "This finding is too large to send to the AI." : (AI_MESSAGES[res.status] ?? AI_MESSAGES[500]);
    throw new FixApiError(code ?? "internal", wait ? base.replace(/ Wait a minute and try again\.$/, "") + waitText(wait) : base, res.status, wait);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  return {
    explanation: typeof b.explanation === "string" && b.explanation.trim() ? b.explanation : null,
    patch: isPatch(b.patch) ? { ...b.patch, followUps: Array.isArray(b.patch.followUps) ? b.patch.followUps.filter((s) => typeof s === "string") : [] } : null,
    note: typeof b.note === "string" ? b.note : undefined,
  };
}

export async function openFixPr(
  input: { repo: string; commit?: string; patches: (Patch & { ruleId: string })[]; token: string; title?: string },
  signal?: AbortSignal,
): Promise<FixPrResponse> {
  const res = await post("/api/fix-pr", input, signal);
  const body = await readJson(res);
  if (!res.ok) {
    const { code, message: reason, retryAfter } = errorBody(body);
    const known = code && Object.hasOwn(PR_MESSAGES, code) ? (code as FixPrErrorCode) : statusToPrCode(res.status);
    const wait = known === "rate_limited" ? retryAfterOf(res, retryAfter) : undefined;
    const message =
      res.status === 413
        ? "Too many patches or too much code for one pull request. Select fewer patches and try again."
        : wait
          ? PR_MESSAGES.rate_limited.replace(/ Wait a few minutes and try again\.$/, "") + waitText(wait)
          : // The server knows which step failed and why (plain text, token removed); the table is the fallback.
            (reason ?? PR_MESSAGES[known]);
    throw new FixApiError(known, message, res.status, wait);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const url = typeof b.url === "string" ? b.url : "";
  // Only ever link to a pull request on github.com.
  if (!/^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/pull\/\d+$/.test(url)) {
    throw new FixApiError("github_error", PR_MESSAGES.github_error, res.status);
  }
  return { url, branch: typeof b.branch === "string" ? b.branch : "", number: typeof b.number === "number" ? b.number : 0 };
}

function statusToPrCode(status: number): FixPrErrorCode {
  switch (status) {
    case 400:
      return "bad_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 429:
      return "rate_limited";
    case 502:
      return "github_error";
    default:
      return "internal";
  }
}
