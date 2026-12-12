/**
 * Errors raised inside the AI layer. Every message here is our own copy (or a provider message
 * that has been scrubbed and shortened): never a raw stack, URL with credentials, or API key.
 */
export type AiErrorCode =
  | "bad_request" // the provider config or finding is unusable
  | "provider_not_allowed" // this server does not allow that provider / address
  | "provider_error" // the provider failed, rejected the key, or replied with something unusable
  | "timeout" // the provider took too long
  | "aborted" // the caller went away
  | "internal";

export class AiError extends Error {
  readonly code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.name = "AiError";
    this.code = code;
  }
}

export function isAiError(err: unknown): err is AiError {
  return err instanceof AiError;
}
