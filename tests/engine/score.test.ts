import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gradeFor, pickTop, scoreFindings, sortFindings } from "../../src/engine/score";
import type { Finding, Severity } from "../../src/engine/types";

let n = 0;
function f(ruleId: string, severity: Severity, extra: Partial<Finding> = {}): Finding {
  n++;
  return { id: `f${n}`, ruleId, severity, title: ruleId, file: `src/f${n}.ts`, line: 1, snippet: [], inTestCode: false, confidence: "high", ...extra };
}

describe("scoring", () => {
  it("first finding full weight, extras 40%, cap at 2x", () => {
    assert.equal(scoreFindings([]).score, 100);
    assert.equal(scoreFindings([f("secret.hardcoded", "critical")]).score, 75);
    // 25 + 10 = 35
    assert.equal(scoreFindings([f("secret.hardcoded", "critical"), f("secret.hardcoded", "critical")]).score, 65);
    // 25 + 4*10 = 65, capped at 50
    const five = Array.from({ length: 5 }, () => f("secret.hardcoded", "critical"));
    const r = scoreFindings(five);
    assert.equal(r.score, 50);
    assert.deepEqual(r.deductions, [{ ruleId: "secret.hardcoded", title: "Hardcoded secret", count: 5, points: 50 }]);
  });

  it("mixed severities within a rule and across rules", () => {
    // rule A: critical 25 + low 0.8 = 25.8; rule B: high 12 + medium 2 = 14; rule C: low 2  => 41.8 => 58
    const r = scoreFindings([f("A", "low"), f("A", "critical"), f("B", "high"), f("B", "medium"), f("C", "low")]);
    assert.equal(r.score, 58);
    assert.equal(r.grade, "D");
    assert.deepEqual(r.deductions.map((d) => [d.ruleId, d.points]), [["A", 25.8], ["B", 14], ["C", 2]]);
    assert.deepEqual(r.counts, { critical: 1, high: 1, medium: 1, low: 2 });
  });

  it("test-code findings are counted but not scored; score floors at 0", () => {
    const r = scoreFindings([f("A", "critical", { inTestCode: true })]);
    assert.equal(r.score, 100);
    assert.equal(r.counts.critical, 1);
    const many = ["A", "B", "C", "D", "E"].map((id) => f(id, "critical"));
    assert.equal(scoreFindings(many).score, 0);
    assert.equal(scoreFindings(many).grade, "F");
  });

  it("grade boundaries", () => {
    assert.deepEqual([90, 89, 75, 74, 60, 59, 40, 39].map(gradeFor), ["A", "B", "B", "C", "C", "D", "D", "F"]);
  });
});

describe("ordering and top three", () => {
  it("sorts by severity, confidence, flow, test code, path", () => {
    const a = f("A", "high", { confidence: "medium", file: "a" });
    const b = f("A", "high", { file: "z" });
    const c = f("A", "high", { file: "y", flow: [{ kind: "source", label: "x", line: 1, code: "" }] });
    const d = f("A", "high", { file: "b", inTestCode: true, flow: [{ kind: "source", label: "x", line: 1, code: "" }] });
    const e = f("A", "critical", { file: "q" });
    assert.deepEqual(sortFindings([a, b, c, d, e]).map((x) => x.id), [e.id, c.id, d.id, b.id, a.id]);
  });

  it("prefers distinct rules within a severity, skips test code, never promotes lower severity", () => {
    const s1 = f("secret.hardcoded", "critical", { file: "a" });
    const s2 = f("secret.hardcoded", "critical", { file: "b" });
    const s3 = f("secret.hardcoded", "critical", { file: "c" });
    const inj = f("inject.sql", "critical", { file: "d" });
    const t = f("auth.x", "critical", { file: "e", inTestCode: true });
    const low = f("config.y", "low", { file: "f" });
    const sorted = sortFindings([s1, s2, s3, inj, t, low]);
    assert.deepEqual(pickTop(sorted), [s1.id, s2.id, inj.id]);
    assert.deepEqual(pickTop(sortFindings([low, t])), [low.id]);
  });
});
