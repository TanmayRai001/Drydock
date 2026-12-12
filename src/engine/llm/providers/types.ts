import type { BuiltPrompt } from "../prompt";

export interface CompletionRequest {
  prompt: Pick<BuiltPrompt, "system" | "user">;
  signal?: AbortSignal;
}

/** Largest provider response body we read, in bytes. Replies are a short JSON object. */
export const MAX_RESPONSE_BYTES = 512 * 1024;
