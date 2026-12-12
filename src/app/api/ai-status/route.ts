import { connection } from "next/server";
import { aiStatusResponse } from "@/server/fix/ai-status";

// Reports which AI providers this server allows. The answer must reflect the server's runtime
// environment, not the build machine's, so `connection()` opts this GET out of prerendering under
// Cache Components. (Before, the handler read `request.headers` only when Ollama was enabled, so the
// build prerendered it with the build machine's settings and runtime env changes were ignored.)
export async function GET(request: Request): Promise<Response> {
  await connection();
  return aiStatusResponse(request);
}
