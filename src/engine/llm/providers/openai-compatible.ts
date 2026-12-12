/**
 * Any OpenAI-compatible chat completions endpoint (POST {baseUrl}/chat/completions with a bearer
 * key). The base URL comes from the client, so it is validated in policy.ts and the connection
 * goes through the DNS-guarded transport (net.ts).
 *
 * Only `model`, `messages` and `stream` are sent: optional fields such as `temperature`,
 * `max_tokens` and `response_format` are rejected by some compatible servers or some models.
 */
import { AiError } from "../errors";
import { requestJson } from "../http";
import { transport } from "../net";
import { MAX_RESPONSE_BYTES, type CompletionRequest } from "./types";

export interface OpenAiTarget {
  url: string; // .../chat/completions
  model: string;
  apiKey: string;
  timeoutMs: number;
}

export async function openAiCompatibleComplete(target: OpenAiTarget, req: CompletionRequest): Promise<string> {
  const data = await requestJson(transport.guardedFetch, target.url, {
    providerName: "The provider",
    timeoutMs: target.timeoutMs,
    maxBytes: MAX_RESPONSE_BYTES,
    signal: req.signal,
    secrets: [target.apiKey],
    headers: { authorization: `Bearer ${target.apiKey}` },
    body: {
      model: target.model,
      stream: false,
      messages: [
        { role: "system", content: req.prompt.system },
        { role: "user", content: req.prompt.user },
      ],
    },
  });
  const choice = (data as { choices?: unknown } | null)?.choices;
  const first = Array.isArray(choice) ? (choice[0] as { message?: { content?: unknown; refusal?: unknown }; finish_reason?: unknown } | undefined) : undefined;
  if (first?.finish_reason === "content_filter" || (typeof first?.message?.refusal === "string" && first.message.refusal)) {
    throw new AiError("provider_error", "The provider declined to answer this request.");
  }
  const content = first?.message?.content;
  if (typeof content === "string" && content) return content;
  if (Array.isArray(content)) {
    const text = content
      .map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : ""))
      .join("");
    if (text) return text;
  }
  throw new AiError("provider_error", "The provider's reply didn't contain a message.");
}
