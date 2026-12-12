/**
 * Ollama (local models). API: POST {base}/api/chat with stream false; GET {base}/api/tags lists
 * installed models. The base URL comes only from the server environment (see policy.ts).
 */
import { AiError } from "../errors";
import { requestJson } from "../http";
import { transport } from "../net";
import { MODEL_NAME } from "../policy";
import { MAX_RESPONSE_BYTES, type CompletionRequest } from "./types";

/** JSON schema passed as Ollama's `format`, so the model's sampler can only emit this shape. */
export const REPLY_SCHEMA = {
  type: "object",
  properties: { explanation: { type: "string" }, replacement: { type: "string" } },
  required: ["explanation", "replacement"],
} as const;

export interface OllamaTarget {
  url: string; // .../api/chat
  model: string;
  timeoutMs: number;
  numCtx: number;
}

export async function ollamaComplete(target: OllamaTarget, req: CompletionRequest): Promise<string> {
  const data = await requestJson(transport.fetch, target.url, {
    providerName: "Ollama",
    timeoutMs: target.timeoutMs,
    maxBytes: MAX_RESPONSE_BYTES,
    signal: req.signal,
    body: {
      model: target.model,
      stream: false,
      format: REPLY_SCHEMA,
      options: { temperature: 0.1, num_ctx: target.numCtx },
      messages: [
        { role: "system", content: req.prompt.system },
        { role: "user", content: req.prompt.user },
      ],
    },
  });
  const content = (data as { message?: { content?: unknown } } | null)?.message?.content;
  if (typeof content !== "string") throw new AiError("provider_error", "Ollama's reply didn't contain a message.");
  return content;
}

/** Installed model names, or null when Ollama can't be reached. Never throws. */
export async function listOllamaModels(baseUrl: string, timeoutMs = 2500): Promise<string[] | null> {
  try {
    const data = await requestJson(transport.fetch, `${baseUrl}/api/tags`, {
      method: "GET",
      providerName: "Ollama",
      timeoutMs,
      maxBytes: 256 * 1024,
    });
    const models = (data as { models?: unknown } | null)?.models;
    if (!Array.isArray(models)) return [];
    const names = models
      .map((m) => (m && typeof m === "object" ? (m as { name?: unknown; model?: unknown }).name ?? (m as { model?: unknown }).model : undefined))
      .filter((n): n is string => typeof n === "string" && MODEL_NAME.test(n));
    return [...new Set(names)].slice(0, 100);
  } catch {
    return null;
  }
}
