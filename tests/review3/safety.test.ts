/**
 * Review 3 regression tests: env values in captured context, the rate-limit key behind trusted
 * proxies, and the clone's work-tree size gate.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { unquoteGitPath } from "../../src/engine/detectors/history";
import { workTreeBytes } from "../../src/engine/fetch";
import { scanDirectory } from "../../src/engine/scan";
import { clientKey } from "../../src/server/scan/client-key";
import { ALNUM, fake, tempTree } from "../engine/helpers";

describe("review3: .env values never reach context or the fix prompt", () => {
  it("masks every value, including ones whose names don't look sensitive", async () => {
    // Values that isSensitiveEnvEntry does not recognise by name, next to one it does.
    const values = {
      apiKey: fake(24, ALNUM, 301),
      mailPass: "Hx" + fake(14, ALNUM, 302),
      smtpPass: "pa55" + fake(8, ALNUM, 303),
      pin: "88" + fake(5, "0123456789", 304),
    };
    const t = tempTree({
      ".env": `API_KEY=${values.apiKey}\nMAIL_PASS=${values.mailPass}\nSMTP_PASS=${values.smtpPass}\nADMIN_PIN=${values.pin}\n`,
      "src/a.js": "export const x = 1;\n",
    });
    try {
      const r = await scanDirectory(t.dir);
      const env = r.findings.find((f) => f.ruleId === "secret.env-committed");
      assert.ok(env?.context, "the env finding has a context region");
      const json = JSON.stringify(r);
      for (const [name, v] of Object.entries(values)) assert.ok(!json.includes(v), `${name} leaked into the result`);
      assert.match(env.context.code, /^MAIL_PASS=Hx\w{0,2}•+$/m);
    } finally {
      t.cleanup();
    }
  });
});

describe("review3: rate-limit key behind trusted proxies", () => {
  const saved = process.env.DRYDOCK_PROXY_HOPS;
  afterEach(() => {
    if (saved === undefined) delete process.env.DRYDOCK_PROXY_HOPS;
    else process.env.DRYDOCK_PROXY_HOPS = saved;
  });

  it("uses the proxy-appended address even when the client sends more than 20 forged entries", () => {
    process.env.DRYDOCK_PROXY_HOPS = "1";
    const forged = Array.from({ length: 30 }, (_, i) => `10.9.${i}.1`).join(", ");
    const key = clientKey(new Headers({ "x-forwarded-for": `${forged}, 203.0.113.50` }));
    assert.equal(key, "203.0.113.50");
    // Changing the forged part must not change the key.
    const other = Array.from({ length: 30 }, (_, i) => `10.8.${i}.7`).join(", ");
    assert.equal(clientKey(new Headers({ "x-forwarded-for": `${other}, 203.0.113.50` })), "203.0.113.50");
  });

  it("with two hops, takes the second entry from the right", () => {
    process.env.DRYDOCK_PROXY_HOPS = "2";
    const forged = Array.from({ length: 25 }, (_, i) => `198.51.100.${i}`).join(",");
    assert.equal(clientKey(new Headers({ "x-forwarded-for": `${forged},203.0.113.9,192.0.2.1` })), "203.0.113.9");
  });

  it("does not fall back to a client-supplied X-Real-IP when proxies are configured", () => {
    process.env.DRYDOCK_PROXY_HOPS = "1";
    assert.equal(clientKey(new Headers({ "x-real-ip": "203.0.113.77" })), "unknown");
    assert.equal(clientKey(new Headers({ "x-forwarded-for": "not-an-ip", "x-real-ip": "203.0.113.77" })), "unknown");
  });

  it("without proxies configured, keeps the documented behaviour", () => {
    delete process.env.DRYDOCK_PROXY_HOPS;
    assert.equal(clientKey(new Headers({ "x-forwarded-for": "203.0.113.1, 10.0.0.1" })), "203.0.113.1");
    assert.equal(clientKey(new Headers({ "x-real-ip": "203.0.113.77" })), "203.0.113.77");
  });
});

describe("review3: the clone's work tree is sized before checkout", () => {
  it("sums blob sizes from real `git ls-tree -r -l -z` output, ignoring submodules", () => {
    // Windows can't create a file name with a newline, so there the odd name is left out.
    const odd: Record<string, string> = process.platform === "win32" ? {} : { "weird\nname.js": "z" };
    const t = tempTree({ "a.txt": "x".repeat(1000), "dir/b.js": "y".repeat(234), ...odd });
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args], { cwd: t.dir, encoding: "utf8" });
      git("init", "-q");
      git("add", "-A");
      // A submodule entry (gitlink) has no size.
      git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
      git("commit", "-q", "-m", "x");
      const out = git("ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD");
      assert.equal(workTreeBytes(out), 1234 + Object.keys(odd).length);
    } finally {
      t.cleanup();
    }
  });

  it("a blob that would expand past the cap is caught before anything is written", () => {
    // What a compression bomb looks like: a tiny pack, a 4 GB blob listed under two paths.
    const sha = "a".repeat(40);
    const out = `100644 blob ${sha} 4294967296\tzeros.bin\u0000100644 blob ${sha} 4294967296\tcopy/zeros.bin\u0000`;
    assert.equal(workTreeBytes(out), 8 * 1024 ** 3);
  });

  it("fails closed on output it can't parse", () => {
    assert.equal(workTreeBytes("garbage\u0000"), Number.POSITIVE_INFINITY);
    assert.equal(workTreeBytes(""), 0);
  });
});

describe("review3: history paths with C-quoted names", () => {
  it("unquotes in one pass (escaped backslash before t, newline, octal UTF-8)", () => {
    assert.equal(unquoteGitPath("a\\\\tb"), "a\\tb");
    assert.equal(unquoteGitPath("a\\tb\\nc\\\"d"), 'a\tb\nc"d');
    assert.equal(unquoteGitPath("caf\\303\\251.env"), "café.env");
  });

  const noNewlineNames = process.platform === "win32" && "Windows can't create a file name with a newline";
  it("a .env still in the tree under a name with a newline is not reported as deleted", { skip: noNewlineNames }, async () => {
    const t = tempTree({ "src/a.js": "export const x = 1;\n" });
    try {
      const name = "conf\nprod.env";
      writeFileSync(path.join(t.dir, name), `DB_PASSWORD=${fake(18, ALNUM, 401)}\n`);
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args], { cwd: t.dir, encoding: "utf8" });
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "init");
      const r = await scanDirectory(t.dir);
      assert.ok(r.findings.some((f) => f.ruleId === "secret.env-committed" && f.file === name));
      assert.equal(r.findings.filter((f) => f.ruleId === "secret.history").length, 0, JSON.stringify(r.findings.map((f) => [f.ruleId, f.file])));
    } finally {
      t.cleanup();
    }
  });
});
