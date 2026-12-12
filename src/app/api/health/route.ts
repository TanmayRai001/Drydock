/**
 * GET /api/health: a tiny liveness check for container hosts and the Dockerfile HEALTHCHECK.
 *
 * Returns {"status":"ok","git":true} when the server is up and `git` (needed to clone repos)
 * runs. The git check runs once per process, so polling this endpoint never spawns processes.
 * No versions, paths, hostnames or environment details are included.
 */
import { connection } from "next/server";
import { runGit } from "@/engine/fetch";

let gitOk: Promise<boolean> | null = null;

function checkGit(): Promise<boolean> {
  gitOk ??= runGit(["--version"], { timeoutMs: 5_000, maxBytes: 4_096 })
    .then((r) => r.code === 0 && r.stdout.startsWith("git version"))
    .catch(() => false);
  return gitOk;
}

export async function GET(): Promise<Response> {
  // With Cache Components a GET handler that reads no request data is prerendered; a health
  // check must answer per request.
  await connection();
  const git = await checkGit();
  return new Response(JSON.stringify({ status: git ? "ok" : "degraded", git }) + "\n", {
    status: git ? 200 : 503,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
