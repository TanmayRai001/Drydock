/**
 * Anthropic Messages API with the user's own key, through the official SDK (@anthropic-ai/sdk).
 *
 * - A client is built per request with the user's key and dropped afterwards: nothing is cached.
 * - The base URL is fixed (ANTHROPIC_BASE_URL in the server's environment is ignored), the key is
 *   passed explicitly (so the SDK reads no credential from the environment), SDK logging is off
 *   (ANTHROPIC_LOG can't turn on request logging) and OpenTelemetry spans are off.
 * - The model id is a required user setting; there is no default model in code.
 * - The SDK sets the API version header itself. No sampling parameters are sent.
 * - Redirects are refused, replies over MAX_RESPONSE_BYTES are cut off, and the whole call,
 *   retries included, ends at the configured timeout.
 * - SDK error classes map to our error codes; the provider's own message is passed on only as a
 *   short scrubbed excerpt, never the SDK's error text (which can quote the response body).
 */
import Anthropic from "@anthropic-ai/sdk";
import { AiError } from "../errors";
import { oneLine, scrubSecrets } from "../scrub";
import { MAX_RESPONSE_BYTES, type CompletionRequest } from "./types";

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
/** One quick retry for transient failures (429/5xx/connection); the overall deadline still applies. */
export const ANTHROPIC_MAX_RETRIES = 1;
const MAX_TOKENS = 16_000;

export interface AnthropicTarget {
  url: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

class TooLarge extends Error {}

/**
 * fetch for the SDK: global fetch (read at call time, so tests can replace it) with redirects
 * refused and the response body capped.
 */
function cappedFetch(state: { tooLarge: boolean }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await globalThis.fetch(input, { ...init, redirect: "error" });
    if (!res.body) return res;
    let size = 0;
    const capped = res.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size > MAX_RESPONSE_BYTES) {
            state.tooLarge = true;
            controller.error(new TooLarge("reply too large"));
            return;
          }
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(capped, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof fetch;
}

/** The provider's own error text (Anthropic's `error.message`), scrubbed and short. */
function detail(err: InstanceType<typeof Anthropic.APIError>, secrets: string[]): string {
  const msg = typeof err.apiMessage === "string" ? err.apiMessage : "";
  return msg ? ` Anthropic said: "${oneLine(scrubSecrets(msg, secrets), 180)}"` : "";
}

function mapError(err: unknown, ctx: { timedOut: boolean; callerAborted: boolean; tooLarge: boolean; secrets: string[]; timeoutMs: number }): AiError {
  if (err instanceof AiError) return err;
  if (ctx.tooLarge) return new AiError("provider_error", "Anthropic's reply was larger than this server accepts.");
  if (ctx.timedOut || err instanceof Anthropic.APIConnectionTimeoutError) {
    return new AiError("timeout", `Anthropic didn't answer within ${Math.round(ctx.timeoutMs / 1000)} seconds.`);
  }
  if (ctx.callerAborted || err instanceof Anthropic.APIUserAbortError) return new AiError("aborted", "The request was cancelled.");
  // Most specific first.
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiError("provider_error", "Anthropic rejected the API key. Check that it is correct and has access to this model." + detail(err, ctx.secrets));
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new AiError("provider_error", "Anthropic couldn't find that model. Check the model id in your Anthropic console." + detail(err, ctx.secrets));
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new AiError("provider_error", "Anthropic is rate limiting this key or account. Wait a little and try again." + detail(err, ctx.secrets));
  }
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.UnprocessableEntityError) {
    return new AiError("provider_error", "Anthropic rejected the request." + detail(err, ctx.secrets));
  }
  if (err instanceof Anthropic.InternalServerError) {
    return new AiError("provider_error", "Anthropic had an error or is overloaded. Try again in a moment.");
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new AiError("provider_error", "Couldn't reach Anthropic.");
  }
  if (err instanceof Anthropic.APIError) {
    return new AiError("provider_error", typeof err.status === "number" ? `Anthropic returned an unexpected response (HTTP ${err.status}).` : "Couldn't reach Anthropic.");
  }
  // Anything else (a malformed reply, an SDK bug): our own words only.
  return new AiError("provider_error", "Anthropic's reply couldn't be read.");
}

export async function anthropicComplete(target: AnthropicTarget, req: CompletionRequest): Promise<string> {
  if (req.signal?.aborted) throw new AiError("aborted", "The request was cancelled.");
  const state = { timedOut: false, callerAborted: false, tooLarge: false };
  const controller = new AbortController();
  const timer = setTimeout(() => {
    state.timedOut = true;
    controller.abort(new DOMException("AI provider timed out", "TimeoutError"));
  }, target.timeoutMs);
  const onAbort = () => {
    state.callerAborted = true;
    controller.abort(new DOMException("Cancelled", "AbortError"));
  };
  req.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const client = new Anthropic({
      apiKey: target.apiKey,
      baseURL: ANTHROPIC_BASE_URL,
      maxRetries: ANTHROPIC_MAX_RETRIES,
      timeout: target.timeoutMs,
      fetch: cappedFetch(state),
      logLevel: "off",
      openTelemetry: false,
    });
    let message: Anthropic.Message;
    try {
      // No temperature/top_p/top_k. Recent models think before answering, and thinking counts
      // toward max_tokens, so leave headroom.
      message = await client.messages.create(
        {
          model: target.model,
          max_tokens: MAX_TOKENS,
          system: req.prompt.system,
          messages: [{ role: "user", content: req.prompt.user }],
        },
        { signal: controller.signal, timeout: target.timeoutMs, maxRetries: ANTHROPIC_MAX_RETRIES },
      );
    } catch (err) {
      throw mapError(err, { ...state, secrets: [target.apiKey], timeoutMs: target.timeoutMs });
    }
    if (message.stop_reason === "refusal") throw new AiError("provider_error", "Anthropic declined to answer this request.");
    let text = "";
    for (const block of message.content ?? []) {
      if (block.type === "text") text += block.text;
    }
    if (!text) throw new AiError("provider_error", "Anthropic's reply didn't contain any text.");
    return text;
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}
