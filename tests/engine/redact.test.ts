import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redactAll, redactedSnippet, scrubFinding, secretsForFile } from "../../src/engine/detectors/secrets";
import type { Finding } from "../../src/engine/types";
import { redact, redactIn } from "../../src/engine/util";
import { make, pem, src } from "./helpers";

/** No 8+ char window of the secret may appear anywhere in the finding. */
function assertNoLeak(obj: unknown, secret: string) {
  const json = JSON.stringify(obj);
  for (let i = 0; i + 8 <= secret.length; i++) {
    const w = secret.slice(i, i + 8);
    assert.ok(!json.includes(w), `leaked fragment ${w}`);
  }
}

describe("redaction", () => {
  it("redact keeps at most 4 chars and never returns the value", () => {
    for (const s of [make.stripeLive(), make.github(), "abcd", "x", make.anthropic()]) {
      const r = redact(s);
      assert.notEqual(r, s);
      assert.ok(!r.includes(s.slice(0, 5)) || s.length < 5);
    }
    const s = make.openai();
    assert.ok(!redactIn(`key=${s};again=${s}`, s).includes(s));
  });

  it("redactAll masks multi-line PEM bodies fragment by fragment", () => {
    const body = make.pemBody();
    const text = pem(body);
    const out = redactAll(text, [body]);
    for (const line of body.split("\n")) assert.ok(!out.includes(line.slice(4)));
  });

  it("redacts before truncating long lines, so no partial secret survives", () => {
    const s = make.stripeLive();
    const line = "x".repeat(230) + `"${s}"`;
    const snip = redactedSnippet((n) => (n === 1 ? line : undefined), 1, 1, { values: [s] });
    assert.ok(!snip[0].text.includes(s.slice(0, 12)));
  });

  it("findings for every provider never contain the raw value", () => {
    const secrets = [make.awsKeyId(), make.awsSecret(), make.github(), make.githubPat(), make.stripeLive(), make.openai(), make.anthropic(), make.slack(), make.sendgrid(), make.npm()];
    const content = secrets.map((s, i) => `const k${i} = "${s}";`).join("\n");
    const findings = secretsForFile(src("src/keys.ts", content));
    assert.ok(findings.length >= 9);
    for (const s of secrets) assertNoLeak(findings, s);
  });

  it("env-file snippets mask every value, even ones that aren't flagged", () => {
    const pw = "Plain" + "Value" + "9xq";
    const content = `PORT=3000\nSOME_SETTING=${pw}\nSTRIPE_KEY=${make.stripeLive()}\n`;
    const findings = secretsForFile(src(".env", content, "env"));
    assert.ok(findings.length > 0);
    assertNoLeak(findings, pw);
    assertNoLeak(findings, make.stripeLive());
  });

  it("scrubFinding wipes anything that slipped through", () => {
    const s = make.github();
    const f: Finding = { id: "x", ruleId: "secret.hardcoded", severity: "critical", title: `bad ${s}`, file: "a", line: 1, snippet: [{ n: 1, text: `t=${s}`, hit: true }], evidence: s, inTestCode: false, confidence: "high" };
    scrubFinding(f, [s]);
    assertNoLeak(f, s);
  });

  it("private keys in findings are redacted", () => {
    const body = make.pemBody();
    const findings = secretsForFile(src("certs/key.json", JSON.stringify({ key: pem(body) }), "config"));
    assert.equal(findings.length, 1);
    for (const line of body.split("\n")) assertNoLeak(findings, line);
    const multi = secretsForFile(src("src/key.ts", "const k = `" + pem(body) + "`;"));
    assert.equal(multi.length, 1);
    for (const line of body.split("\n")) assertNoLeak(multi, line);
  });
});
