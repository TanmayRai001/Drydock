/**
 * What this server allows, read from its own environment, and the resolution of a client's
 * ProviderConfig into a concrete endpoint. Anything URL-shaped for Ollama comes from the server
 * environment only; a client-supplied Ollama baseUrl is ignored.
 */
import { AiError } from "./errors";
import { parseHostAllowList, validateRemoteBaseUrl } from "./net";
import type { ProviderConfig } from "./index";

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export interface AiPolicy {
  ollama: {
    enabled: boolean;
    /** Origin plus optional path, no trailing slash, no credentials. */
    baseUrl: string;
    timeoutMs: number;
    numCtx: number;
    defaultModel?: string;
  };
  /** Anthropic and OpenAI-compatible providers with the user's own key. */
  byoKey: boolean;
  remoteTimeoutMs: number;
  /** SHIPCHECK_AI_HOSTS, or null when any public host is allowed. */
  aiHosts: string[] | null;
}

type Env = Record<string, string | undefined>;

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Operator-configured Ollama URL: http(s), no credentials, no query. Falls back to the default. */
function ollamaBaseUrl(raw: string | undefined): string {
  if (!raw || !raw.trim()) return DEFAULT_OLLAMA_URL;
  try {
    const u = new URL(raw.trim());
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) return DEFAULT_OLLAMA_URL;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return DEFAULT_OLLAMA_URL;
  }
}

export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
export const API_KEY = /^[\x21-\x7e]{8,512}$/;

export function readAiPolicy(env: Env = process.env): AiPolicy {
  const defaultModel = env.SHIPCHECK_OLLAMA_MODEL?.trim();
  return {
    ollama: {
      enabled: env.SHIPCHECK_ALLOW_LOCAL === "1" || env.SHIPCHECK_ENABLE_OLLAMA === "1",
      baseUrl: ollamaBaseUrl(env.SHIPCHECK_OLLAMA_URL),
      timeoutMs: intEnv(env.SHIPCHECK_OLLAMA_TIMEOUT_MS, 90_000, 5_000, 140_000),
      numCtx: intEnv(env.SHIPCHECK_OLLAMA_NUM_CTX, 8192, 2048, 32768),
      defaultModel: defaultModel && MODEL_NAME.test(defaultModel) ? defaultModel : undefined,
    },
    byoKey: env.SHIPCHECK_ALLOW_BYO_KEY !== "0",
    remoteTimeoutMs: intEnv(env.SHIPCHECK_AI_TIMEOUT_MS, 90_000, 5_000, 140_000),
    aiHosts: parseHostAllowList(env.SHIPCHECK_AI_HOSTS),
  };
}

export type ResolvedProvider =
  | { provider: "ollama"; url: string; model: string; timeoutMs: number; numCtx: number }
  | { provider: "anthropic"; url: string; model: string; apiKey: string; timeoutMs: number }
  | { provider: "openai-compatible"; url: string; model: string; apiKey: string; timeoutMs: number };

function requireModel(model: unknown, example: string): string {
  if (typeof model !== "string" || !model.trim()) throw new AiError("bad_request", `Choose a model name, for example ${example}.`);
  const m = model.trim();
  if (!MODEL_NAME.test(m)) throw new AiError("bad_request", "The model name contains characters that aren't allowed.");
  return m;
}

function requireKey(key: unknown): string {
  if (typeof key !== "string" || !key) throw new AiError("bad_request", "Enter your API key. It is used for this request only and never stored.");
  if (!API_KEY.test(key)) throw new AiError("bad_request", "The API key looks malformed (it must be 8 to 512 visible characters with no spaces).");
  return key;
}

/** Turn a client's ProviderConfig into an endpoint this server is willing to call. Throws AiError. */
export function resolveProvider(config: ProviderConfig, policy: AiPolicy): ResolvedProvider {
  switch (config.provider) {
    case "ollama": {
      if (!policy.ollama.enabled) {
        throw new AiError("provider_not_allowed", "Local models are turned off on this server. Run Shipcheck on your own machine with SHIPCHECK_ENABLE_OLLAMA=1.");
      }
      // config.baseUrl is deliberately ignored: the address comes from the server's environment.
      const model = config.model?.trim() ? requireModel(config.model, "a local coder model") : policy.ollama.defaultModel;
      if (!model) throw new AiError("bad_request", "Choose a local model (one listed by `ollama list`).");
      return { provider: "ollama", url: `${policy.ollama.baseUrl}/api/chat`, model, timeoutMs: policy.ollama.timeoutMs, numCtx: policy.ollama.numCtx };
    }
    case "anthropic": {
      if (!policy.byoKey) throw new AiError("provider_not_allowed", "This server doesn't accept API keys.");
      const apiKey = requireKey(config.apiKey);
      const model = requireModel(config.model, "the Claude model id shown in your Anthropic console");
      return { provider: "anthropic", url: ANTHROPIC_URL, model, apiKey, timeoutMs: policy.remoteTimeoutMs };
    }
    case "openai-compatible": {
      if (!policy.byoKey) throw new AiError("provider_not_allowed", "This server doesn't accept API keys.");
      const check = validateRemoteBaseUrl(config.baseUrl, policy.aiHosts);
      if (!check.ok || !check.url) throw new AiError("provider_not_allowed", check.reason ?? "That base URL isn't allowed.");
      const apiKey = requireKey(config.apiKey);
      const model = requireModel(config.model, "the model id your provider documents");
      return { provider: "openai-compatible", url: `${check.url}/chat/completions`, model, apiKey, timeoutMs: policy.remoteTimeoutMs };
    }
    default:
      throw new AiError("bad_request", "Unknown AI provider.");
  }
}
