import assert from "node:assert/strict";
import { test } from "node:test";
import { compareScans, swapLastScan } from "../../src/components/scan/history";
import type { Finding, ScanResult } from "../../src/engine/types";

const memory = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
const result = (score: number, findings: number) =>
  ({ target: "https://github.com/o/r", commit: "abc", score, findings: Array.from({ length: findings }, () => ({ inTestCode: false, snippet: "secret code" }) as unknown as Finding) }) as ScanResult;

test("keeps only the numbers and returns the scan they replace", () => {
  const store = memory();
  assert.equal(swapLastScan(() => store, result(90, 6)), null);
  assert.ok(![...store.data.values()].join().includes("secret code"));
  assert.deepEqual(swapLastScan(() => store, result(100, 0)), { score: 90, findings: 6, commit: "abc" });
  assert.equal(compareScans({ score: 90, findings: 6 }, { score: 100, findings: 0 }), "Score 90 → 100 (up 10). Warnings 6 → 0.");
});

test("blocked or corrupt storage just means no earlier scan", () => {
  const store = memory();
  store.data.set("drydock:last:https://github.com/o/r", "{not json");
  assert.equal(swapLastScan(() => store, result(90, 1)), null);
  assert.equal(
    swapLastScan(() => {
      throw new Error("blocked");
    }, result(90, 1)),
    null,
  );
});
