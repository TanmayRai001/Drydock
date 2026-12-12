/**
 * The demo repository and the stored example reports.
 *
 * - make-demo-repo is deterministic (same files, same commit SHAs).
 * - A scan of it finds the deleted Stripe key in history and every seeded bug.
 * - The committed example JSON files hold no raw secret, no provider-format key and no absolute
 *   path of the machine that built them.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { scanDirectory } from "../../src/engine/scan";
import type { ScanResult } from "../../src/engine/types";
import { DEMO_LABEL, demoSecrets, demoStripeKey, makeDemoRepo, type DemoRepo } from "../../scripts/make-demo-repo";
import { exampleProblems } from "../../scripts/make-examples";

const EXAMPLES_DIR = path.join(__dirname, "..", "..", "src", "data", "examples");

function gitLs(dir: string): string {
  return execFileSync("git", ["ls-tree", "-r", "HEAD"], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
}

describe("demo repo generator", () => {
  let parent = "";
  let a: DemoRepo;
  let b: DemoRepo;
  let result: ScanResult;

  before(async () => {
    parent = mkdtempSync(path.join(tmpdir(), "shipcheck-demo-test-"));
    a = makeDemoRepo(path.join(parent, "a"));
    b = makeDemoRepo(path.join(parent, "b"));
    result = await scanDirectory(a.dir, { label: DEMO_LABEL });
  });

  after(() => {
    if (parent) rmSync(parent, { recursive: true, force: true });
  });

  it("is deterministic: same tree and the same commit SHAs on every run", () => {
    assert.equal(a.head, b.head);
    assert.equal(a.keyCommit, b.keyCommit);
    assert.equal(a.removeCommit, b.removeCommit);
    assert.equal(gitLs(a.dir), gitLs(b.dir));
    assert.equal(a.commits, 10);
  });

  it("refuses to write into a folder that is not empty", () => {
    assert.throws(() => makeDemoRepo(a.dir), /not empty/);
  });

  it("uses a fake key that still matches the Stripe live pattern", () => {
    const key = demoStripeKey();
    assert.match(key, /^sk_live_SHIPCHECKDEMO[A-Za-z0-9]{20}$/);
  });

  it("finds the Stripe key that was deleted from .env but is still in history", () => {
    const h = result.findings.find((f) => f.ruleId === "secret.history" && f.file === ".env" && /Stripe live/.test(f.title));
    assert.ok(h, JSON.stringify(result.findings.map((f) => `${f.ruleId} ${f.file} ${f.title}`)));
    assert.equal(h.severity, "critical");
    assert.equal(h.commit?.sha, a.keyCommit);
    assert.equal(h.commit?.message, "Add Stripe checkout for the Pro plan");
    assert.equal(result.stats.commitsScanned, 10);
  });

  const SEEDED: [rule: string, file: string][] = [
    ["inject.sql", "server/routes/notes.ts"],
    ["inject.code", "server/routes/stats.ts"],
    ["redirect.open", "server/routes/auth.ts"],
    ["xss.dangerous-html", "components/NoteBody.tsx"],
    ["config.cors", "server/index.ts"],
    ["auth.jwt", "server/auth.ts"],
    ["inject.command", "server/routes/export.ts"],
    ["secret.client-exposed", "lib/billing.ts"],
  ];
  for (const [rule, file] of SEEDED) {
    it(`finds the seeded ${rule} bug in ${file}`, () => {
      assert.ok(
        result.findings.some((f) => f.ruleId === rule && f.file === file),
        JSON.stringify(result.findings.map((f) => `${f.ruleId} ${f.file}`)),
      );
    });
  }

  it("reports the SQL bug with a traced flow from req.params.id", () => {
    const sql = result.findings.find((f) => f.ruleId === "inject.sql");
    assert.ok(sql?.flow && sql.flow.length >= 2);
    assert.equal(sql.flow[0].kind, "source");
    assert.match(sql.flow[0].label + sql.flow[0].code, /req\.params\.id/);
  });

  it("never puts a raw demo secret or the temp path into the result", () => {
    const json = JSON.stringify(result);
    assert.deepEqual(exampleProblems(json, demoSecrets(), [a.dir, parent]), []);
    for (const s of demoSecrets()) assert.ok(!json.includes(s));
  });
});

describe("leak checker used by make-examples", () => {
  it("catches a planted secret, a provider pattern and an absolute path", () => {
    const key = demoStripeKey();
    const leaky = JSON.stringify({ target: "x", findings: [{ evidence: key, file: "/tmp/scan-123/a.ts", snippet: [] }] });
    const problems = exampleProblems(leaky, [key], ["/tmp/scan-123"]);
    assert.ok(problems.some((p) => p.includes("unredacted") && p.includes("secret value")));
    assert.ok(problems.some((p) => p.includes("Stripe live")));
    assert.ok(problems.some((p) => p.includes("absolute")));
  });

  it("accepts a redacted value", () => {
    const ok = JSON.stringify({ target: "demo/notes-api", findings: [{ evidence: "sk_l••••••••", snippet: [] }] });
    assert.deepEqual(exampleProblems(ok, [demoStripeKey()], ["/tmp/scan-123"]), []);
  });
});

describe("stored example reports", () => {
  for (const name of ["demo", "nodegoat"]) {
    it(`${name}.json holds no unredacted secret pattern or absolute path`, () => {
      const json = readFileSync(path.join(EXAMPLES_DIR, `${name}.json`), "utf8");
      const secrets = name === "demo" ? demoSecrets() : [];
      assert.deepEqual(exampleProblems(json, secrets, [tmpdir()]), []);
      const r = JSON.parse(json) as ScanResult;
      assert.ok(r.findings.length > 0);
      assert.ok(!path.isAbsolute(r.target));
      for (const f of r.findings) assert.ok(!path.isAbsolute(f.file) && !f.file.includes(".."), f.file);
    });
  }

  it("demo.json is the demo repo, labelled as a demo", () => {
    const r = JSON.parse(readFileSync(path.join(EXAMPLES_DIR, "demo.json"), "utf8")) as ScanResult;
    assert.equal(r.target, DEMO_LABEL);
    assert.ok(r.findings.some((f) => f.ruleId === "secret.history"));
    for (const f of r.findings) if (f.patch) assert.equal(f.patch.file, f.file);
  });

  it("demo.json carries verified rule patches for the seeded bugs that have templates", () => {
    const r = JSON.parse(readFileSync(path.join(EXAMPLES_DIR, "demo.json"), "utf8")) as ScanResult;
    for (const rule of ["inject.sql", "inject.code", "inject.command", "redirect.open", "xss.dangerous-html", "config.cors"]) {
      const f = r.findings.find((x) => x.ruleId === rule);
      assert.ok(f?.patch, `no patch for ${rule}`);
      assert.equal(f.patch.verification.verified, true, rule);
      assert.equal(f.patch.source, "rule");
    }
    // No patch is ever shown for a secret: rotating it is the fix.
    for (const f of r.findings) if (f.ruleId.startsWith("secret.")) assert.equal(f.patch, undefined);
  });

  it("the landing page's diff (src/components/site/VerifiedFix.tsx) matches the stored SQL patch", () => {
    const r = JSON.parse(readFileSync(path.join(EXAMPLES_DIR, "demo.json"), "utf8")) as ScanResult;
    const diff = r.findings.find((x) => x.ruleId === "inject.sql")?.patch?.diff ?? "";
    const landing = readFileSync(path.join(__dirname, "..", "..", "src", "components", "site", "VerifiedFix.tsx"), "utf8");
    assert.match(diff, /^@@ -15,7 \+15,7 @@/m);
    assert.ok(landing.includes("@@ -15,7 +15,7 @@"));
    const del = "  const { rows } = await pool.query(`SELECT * FROM notes WHERE id = ${id}`);";
    const add = "  const { rows } = await pool.query(`SELECT * FROM notes WHERE id = $1`, [id]);";
    assert.ok(diff.includes("-" + del) && diff.includes("+" + add), diff);
    assert.ok(landing.includes(del) && landing.includes(add));
  });
});
