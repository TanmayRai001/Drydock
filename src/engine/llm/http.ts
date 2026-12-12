/**
 * One HTTP helper for every provider: timeout, caller abort, response size cap and error mapping.
 * Error messages are our own copy plus, at most, a short scrubbed excerpt of the provider's own
 * message (useful for "model not found"); the API key never appears in either.
 */
import { AiError } from "./errors";
import { BLOCKED_CODE, type FetchLike } from "./net";
import { oneLine, scrubSecrets } from "./scrub";

export interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
  /** Values to scrub from anything that is passed on (the user's API key). */
  secrets?: (string | undefined)[];
  /** Name shown in messages, e.g. "Ollama". */
  providerName: string;
}

/** Read a response body as text without buffering more than `max` bytes. */
export async function readCappedText(res: Response, max: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* stream already errored */
    }
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder("utf-8").decode(buf);
}

function causeCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === "object"; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The provider's own error text, if it sent one in a common shape. */
function providerDetail(text: string): string | undefined {
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    const err = data?.error;
    if (typeof err === "string") return err;
    if (err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string") return (err as { message: string }).message;
    if (typeof data?.message === "string") return data.message;
  } catch {
    /* not JSON */
  }
  return undefined;
}

function statusMessage(status: number, name: string): string {
  if (status === 401 || status === 403) return `${name} rejected the API key. Check that it is correct and has access to this model.`;
  if (status === 404) return `${name} couldn't find that model or endpoint. Check the model name${name === "Ollama" ? " (run `ollama list`)" : " and base URL"}.`;
  if (status === 429) return `${name} is rate limiting this key or account. Wait a little and try again.`;
  if (status === 400 || status === 422) return `${name} rejected the request.`;
  if (status === 413) return `${name} said the request was too large.`;
  if (status >= 500) return `${name} had an error or is overloaded. Try again in a moment.`;
  return `${name} returned an unexpected response (HTTP ${status}).`;
}

/**
 * Send a request and return the parsed JSON body. Throws AiError for every failure.
 * The timer covers connecting, waiting and reading the body.
 */
export async function requestJson(fetchFn: FetchLike, url: string, opts: RequestOptions): Promise<unknown> {
  const { providerName: name, secrets = [] } = opts;
  if (opts.signal?.aborted) throw new AiError("aborted", "The request was cancelled.");

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("AI provider timed out", "TimeoutError"));
  }, opts.timeoutMs);
  const onAbort = () => controller.abort(new DOMException("Cancelled", "AbortError"));
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  const fail = (err: unknown): never => {
    if (err instanceof AiError) throw err;
    if (timedOut) throw new AiError("timeout", `${name} didn't answer within ${Math.round(opts.timeoutMs / 1000)} seconds.`);
    if (opts.signal?.aborted) throw new AiError("aborted", "The request was cancelled.");
    const code = causeCode(err);
    if (code === BLOCKED_CODE) throw new AiError("provider_not_allowed", "That host resolves to a private or internal network address, so this server won't connect to it.");
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") throw new AiError("provider_error", `Couldn't find ${name}'s host. Check the base URL.`);
    if (code === "ECONNREFUSED") {
      throw new AiError("provider_error", name === "Ollama" ? "Couldn't connect to Ollama. Is it running (`ollama serve`)?" : `Couldn't connect to ${name}.`);
    }
    if (code && /CERT|SSL|TLS/i.test(code)) throw new AiError("provider_error", `${name}'s TLS certificate couldn't be verified.`);
    throw new AiError("provider_error", `Couldn't reach ${name}.`);
  };

  try {
    let res: Response;
    try {
      const headers: Record<string, string> = { accept: "application/json", ...opts.headers };
      let body: string | undefined;
      if (opts.body !== undefined) {
        body = JSON.stringify(opts.body);
        headers["content-type"] = "application/json";
      }
      res = await fetchFn(url, { method: opts.method ?? "POST", headers, body, signal: controller.signal });
    } catch (err) {
      return fail(err);
    }

    let text: string | null;
    try {
      text = await readCappedText(res, opts.maxBytes);
    } catch (err) {
      return fail(err);
    }
    if (text === null) throw new AiError("provider_error", `${name}'s reply was larger than this server accepts.`);

    if (res.status >= 300 && res.status < 400) throw new AiError("provider_error", `${name} tried to redirect the request, which isn't allowed.`);
    if (!res.ok) {
      const detail = providerDetail(text);
      const extra = detail ? ` ${name} said: "${oneLine(scrubSecrets(detail, secrets), 180)}"` : "";
      throw new AiError("provider_error", statusMessage(res.status, name) + extra);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AiError("provider_error", `${name}'s reply wasn't valid JSON.`);
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}
