/**
 * Round 2: GET route handlers that depend on the server's runtime environment must not be
 * prerendered at build time. Under Cache Components a GET handler that reads no request data is
 * prerendered, which froze /api/ai-status at the build machine's settings (Ollama on/off, BYO key
 * on/off). Every GET handler must call `await connection()` before doing anything else.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const API = path.join(__dirname, "..", "..", "src", "app", "api");

describe("GET route handlers run per request", () => {
  const routes = readdirSync(API)
    .map((d) => path.join(API, d, "route.ts"))
    .filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile());

  it("finds the API routes", () => {
    assert.ok(routes.length >= 5);
  });

  for (const file of routes) {
    const src = readFileSync(file, "utf8");
    if (!/export\s+async\s+function\s+GET\b/.test(src)) continue;
    it(`${path.relative(API, file)} awaits connection() first`, () => {
      const body = src.slice(src.search(/export\s+async\s+function\s+GET\b/));
      const firstStatement = body
        .slice(body.indexOf("{") + 1)
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("//"));
      assert.match(src, /import \{[^}]*\bconnection\b[^}]*\} from "next\/server"/);
      assert.match(firstStatement ?? "", /^await connection\(\);/);
    });
  }
});
