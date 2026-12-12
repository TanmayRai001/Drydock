import { readAiPolicy } from "@/engine/llm/policy";
import { listOllamaModels } from "@/engine/llm/providers/ollama";
import type { AiStatus } from "@/server/fix/protocol";
import { clientKey } from "@/server/scan/client-key";
import { SlidingWindowLimiter } from "@/server/scan/limits";

// Reports which AI providers this server allows. Reading `request.headers` makes this GET run at
// request time under Cache Components (it must reflect the server's runtime environment, not the
// build machine's), and the response is marked no-store.
const limiter = new SlidingWindowLimiter(60, 10 * 60 * 1000);

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Type": "application/json; charset=utf-8",
} as const;

export async function GET(request: Request): Promise<Response> {
  const policy = readAiPolicy();
  const status: AiStatus = { ollama: { enabled: policy.ollama.enabled }, byoKey: policy.byoKey };

  if (policy.ollama.enabled) {
    status.ollama.baseUrl = policy.ollama.baseUrl;
    // Probing Ollama costs a local request, so it is rate limited; the static part is always returned.
    if (!limiter.take(clientKey(request.headers))) {
      const models = await listOllamaModels(policy.ollama.baseUrl);
      if (models) status.ollama.models = models;
    }
  }
  return new Response(JSON.stringify(status), { status: 200, headers: HEADERS });
}
