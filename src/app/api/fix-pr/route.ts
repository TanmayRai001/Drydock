import { createFixPrHandler } from "@/server/github/handler";

// POST /api/fix-pr: open a pull request with Shipcheck's verified patches, using a GitHub token
// the user supplies for this one request. Contract: src/server/github/protocol.ts.
// Route handlers run on Node.js (Cache Components rules out the `runtime` segment export).
// The work itself has a 60 s deadline; this leaves room for branch cleanup after a failure.
export const maxDuration = 90;

const handler = createFixPrHandler();

export async function POST(request: Request): Promise<Response> {
  return handler(request);
}
