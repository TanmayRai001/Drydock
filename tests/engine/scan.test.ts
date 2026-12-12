import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RULES } from "../../src/engine/rules/catalog";
import { scanDirectory, scanTarget, ShipcheckError } from "../../src/engine/scan";
import type { ScanStage } from "../../src/engine/types";
import { make, tempTree } from "./helpers";

describe("scanDirectory", () => {
  it("runs every stage and produces a scored, redacted result", async () => {
    const key = make.stripeLive(7);
    const t = tempTree({
      "src/pay.ts": `export const k = "${key}";\n`,
      "tests/fixtures/keys.ts": `export const k = "${make.github(8)}";\n`,
      ".env.example": "NEXT_PUBLIC_ADMIN_PASSWORD=\n",
    });
    try {
      const stages: ScanStage[] = [];
      const r = await scanDirectory(t.dir, { onProgress: (s) => stages.push(s) });
      for (const s of ["files", "secrets", "history", "code", "score", "done"] as ScanStage[]) assert.ok(stages.includes(s), s);
      assert.equal(r.target, t.dir);
      assert.equal(r.stats.filesScanned, 3);
      assert.ok(r.notes.some((n) => /No git history/.test(n)));
      const hard = r.findings.filter((f) => f.ruleId === "secret.hardcoded");
      assert.equal(hard.length, 2);
      assert.equal(hard.find((f) => f.file.startsWith("tests/"))?.inTestCode, true);
      // critical 25 + client-exposed high 12 (the test-fixture key is not scored)
      assert.equal(r.score, 63);
      assert.equal(r.grade, "C");
      assert.equal(r.topIds[0], hard.find((f) => !f.inTestCode)?.id);
      assert.ok(!JSON.stringify(r).includes(key));
      for (const f of r.findings) assert.ok(RULES[f.ruleId], f.ruleId);
    } finally {
      t.cleanup();
    }
  });

  it("honours an aborted signal", async () => {
    const t = tempTree({ "a.ts": "x\n" });
    try {
      const ctrl = new AbortController();
      ctrl.abort();
      await assert.rejects(scanDirectory(t.dir, { signal: ctrl.signal }), (e: unknown) => e instanceof ShipcheckError && e.code === "aborted");
    } finally {
      t.cleanup();
    }
  });
});

describe("scanTarget", () => {
  it("rejects invalid targets with a ShipcheckError", async () => {
    await assert.rejects(scanTarget("https://github.com.evil.com/a/b"), (e: unknown) => e instanceof ShipcheckError && e.code === "invalid-target");
  });

  it("scans a local folder only in local mode", async () => {
    const t = tempTree({ "a.ts": "x\n" });
    try {
      await assert.rejects(scanTarget(t.dir, { clone: { allowLocal: false } }), (e: unknown) => e instanceof ShipcheckError && e.code === "local-not-allowed");
      const r = await scanTarget(t.dir, { clone: { allowLocal: true } });
      assert.equal(r.score, 100);
    } finally {
      t.cleanup();
    }
  });
});
