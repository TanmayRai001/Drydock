import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseLog, scanHistory } from "../../src/engine/detectors/history";
import { collectFiles } from "../../src/engine/files";
import { scanDirectory } from "../../src/engine/scan";
import { make, tempTree } from "./helpers";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
}

describe("history detector", () => {
  it("parses added lines with correct line numbers", () => {
    const out = "\u0001abc123\t2024-01-01T00:00:00Z\tAdd\ndiff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1,0 +5,2 @@\n+one\n++++ two\n";
    const { commits, blocks } = parseLog(out);
    assert.equal(commits.length, 1);
    assert.deepEqual(blocks[0].added, [{ n: 5, text: "one" }, { n: 6, text: "+++ two" }]);
  });

  it("finds a deleted secret and a deleted .env, with the commit that added them", async () => {
    const stripe = make.stripeLive(42);
    const kept = make.github(43);
    const pw = "Zq8" + "vT2kLp9Wm";
    const t = tempTree({ "src/index.ts": "export const x = 1;\n" });
    try {
      git(t.dir, "init", "-q");
      git(t.dir, "add", ".");
      git(t.dir, "commit", "-q", "-m", "Initial commit");

      writeFileSync(path.join(t.dir, "src/pay.ts"), `import Stripe from "stripe";\nexport const stripe = new Stripe("${stripe}");\n`);
      writeFileSync(path.join(t.dir, "src/gh.ts"), `export const token = "${kept}";\n`);
      writeFileSync(path.join(t.dir, ".env"), `NODE_ENV=production\nDB_PASSWORD=${pw}\n`);
      git(t.dir, "add", ".");
      git(t.dir, "commit", "-q", "-m", "Add payments");
      const addSha = git(t.dir, "rev-parse", "HEAD").trim();

      rmSync(path.join(t.dir, "src/pay.ts"));
      rmSync(path.join(t.dir, ".env"));
      git(t.dir, "add", "-A");
      git(t.dir, "commit", "-q", "-m", "Remove secrets");

      const { files } = await collectFiles(t.dir);
      const h = await scanHistory({ root: t.dir, files, hasGit: true, historyDepth: 20 });
      assert.equal(h.commitsScanned, 3);

      const secret = h.findings.find((f) => f.file === "src/pay.ts");
      assert.ok(secret, JSON.stringify(h.findings.map((f) => f.title)));
      assert.equal(secret.ruleId, "secret.history");
      assert.equal(secret.severity, "critical");
      assert.equal(secret.line, 2);
      assert.equal(secret.commit?.sha, addSha.slice(0, 7));
      assert.equal(secret.commit?.message, "Add payments");
      assert.match(secret.commit?.date ?? "", /^\d{4}-\d\d-\d\dT/);

      const env = h.findings.find((f) => f.file === ".env");
      assert.ok(env);
      assert.match(env.evidence ?? "", /DB_PASSWORD/);

      // The GitHub token is still in the tree: that's the secrets detector's job, not history's.
      assert.ok(!h.findings.some((f) => f.file === "src/gh.ts"));
      const json = JSON.stringify(h.findings);
      assert.ok(!json.includes(stripe) && !json.includes(pw));

      // End to end: the live token is reported once (hardcoded), the deleted one once (history).
      const r = await scanDirectory(t.dir);
      assert.equal(r.findings.filter((f) => f.ruleId === "secret.hardcoded").length, 1);
      assert.equal(r.findings.filter((f) => f.ruleId === "secret.history").length, 2);
      assert.equal(r.stats.commitsScanned, 3);
      assert.match(r.commit ?? "", /^[0-9a-f]{40}$/);
    } finally {
      t.cleanup();
    }
  });

  it("reports nothing without git and notes the history limit", async () => {
    const t = tempTree({ "a.ts": "x\n" });
    try {
      const h = await scanHistory({ root: t.dir, files: [], hasGit: false, historyDepth: 20 });
      assert.deepEqual(h, { findings: [], commitsScanned: 0, notes: [] });
      git(t.dir, "init", "-q");
      for (let i = 0; i < 3; i++) {
        writeFileSync(path.join(t.dir, "a.ts"), `x${i}\n`);
        git(t.dir, "commit", "-qam", `c${i}`, "--allow-empty");
        if (i === 0) git(t.dir, "add", ".");
      }
      const h2 = await scanHistory({ root: t.dir, files: [], hasGit: true, historyDepth: 2 });
      assert.equal(h2.commitsScanned, 2);
      assert.ok(h2.notes.some((n) => n.includes("last 2 commits")));
    } finally {
      t.cleanup();
    }
  });
});
