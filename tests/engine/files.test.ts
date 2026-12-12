import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { classifyPath, collectFiles, isEnvExample, isEnvFile } from "../../src/engine/files";
import { tempTree } from "./helpers";

describe("classifyPath", () => {
  it("classifies kinds", () => {
    assert.equal(classifyPath("src/a.ts"), "code");
    assert.equal(classifyPath("src/a.tsx"), "code");
    assert.equal(classifyPath("lib/a.cjs"), "code");
    assert.equal(classifyPath("types/a.d.ts"), null);
    assert.equal(classifyPath(".env"), "env");
    assert.equal(classifyPath("apps/web/.env.local"), "env");
    assert.equal(classifyPath("config/prod.env"), "env");
    assert.equal(classifyPath("package.json"), "config");
    assert.equal(classifyPath("docker-compose.yml"), "config");
    assert.equal(classifyPath(".cursorrules"), "config");
    assert.equal(classifyPath(".cursor/rules/db.mdc"), "config");
    assert.equal(classifyPath(".github/copilot-instructions.md"), "config");
    assert.equal(classifyPath("CLAUDE.md"), "config");
    assert.equal(classifyPath("README.md"), null);
    assert.equal(classifyPath("certs/server.key"), "config");
    assert.equal(classifyPath("deploy/id_rsa"), "config");
    assert.equal(classifyPath("data/big.json", 10 * 1024 * 1024), null);
    assert.equal(classifyPath("package-lock.json"), null);
    assert.equal(classifyPath("public/app.min.js"), null);
    assert.equal(classifyPath("public/app.js.map"), null);
    assert.equal(classifyPath("node_modules/x/index.js"), null);
  });

  it("recognises env examples", () => {
    assert.ok(isEnvFile(".env.example") && isEnvExample(".env.example"));
    assert.ok(isEnvExample(".env.sample") && isEnvExample(".env.local.example") && isEnvExample("example.env"));
    assert.ok(!isEnvExample(".env") && !isEnvExample(".env.production"));
    assert.ok(!isEnvFile("environment.ts"));
  });
});

describe("collectFiles", () => {
  it("skips symlinks, dependency dirs, lockfiles, binaries, big and minified files", async () => {
    const t = tempTree({
      "src/app.ts": "export const a = 1;\n",
      "src/util.test.ts": "test\n",
      ".env": "A=1\n",
      "package.json": "{}\n",
      "package-lock.json": "{}\n",
      "node_modules/lib/index.js": "x\n",
      "dist/out.js": "x\n",
      "vendor/x.js": "x\n",
      "public/app.min.js": "x\n",
      "README.md": "# hi\n",
      "big.js": "// " + "x".repeat(600 * 1024),
      "bundle.js": ("var a=" + "1+".repeat(5000) + "1;").repeat(10),
    });
    try {
      writeFileSync(path.join(t.dir, "bin.js"), Buffer.from([0x61, 0x00, 0x62]));
      mkdirSync(path.join(t.dir, "outside"));
      writeFileSync(path.join(t.dir, "outside", "secret.ts"), "const s = 1;\n");
      // Symlinks to a file, to a directory and to something outside the root.
      symlinkSync(path.join(t.dir, "src/app.ts"), path.join(t.dir, "src/link.ts"));
      symlinkSync(path.join(t.dir, "outside"), path.join(t.dir, "src/linkdir"));
      symlinkSync("/etc/passwd", path.join(t.dir, "passwd.json"));

      const r = await collectFiles(t.dir);
      const paths = r.files.map((f) => f.path).sort();
      assert.deepEqual(paths, [".env", "outside/secret.ts", "package.json", "src/app.ts", "src/util.test.ts"]);
      assert.equal(r.truncated, false);
      assert.ok(r.skipped >= 7, `skipped ${r.skipped}`);
      const test = r.files.find((f) => f.path === "src/util.test.ts");
      assert.equal(test?.inTestCode, true);
      assert.equal(r.files.find((f) => f.path === ".env")?.kind, "env");
    } finally {
      t.cleanup();
    }
  });

  it("caps the file count, keeping env/config and app code ahead of tests", async () => {
    const files: Record<string, string> = { ".env": "A=1\n", "src/main.ts": "x\n" };
    for (let i = 0; i < 10; i++) files[`tests/t${i}.test.ts`] = "x\n";
    const t = tempTree(files);
    try {
      const r = await collectFiles(t.dir, { maxFiles: 3 });
      assert.equal(r.files.length, 3);
      assert.equal(r.truncated, true);
      assert.ok(r.files.some((f) => f.path === ".env"));
      assert.ok(r.files.some((f) => f.path === "src/main.ts"));
    } finally {
      t.cleanup();
    }
  });
});
