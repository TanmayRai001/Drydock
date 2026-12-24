/** A downloaded patch on a normal Windows clone: files have CRLF on disk and git converts them. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { patchText } from "../../src/components/fix/diff";
import type { Patch } from "../../src/engine/types";

it("git apply accepts the download on a CRLF checkout and keeps CRLF", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "drydock-crlf-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "core.autocrlf=true", "-c", "user.name=T", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
    const lines = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`);
    writeFileSync(path.join(dir, "a.js"), lines.join("\r\n") + "\r\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    const patch: Patch = {
      file: "a.js",
      startLine: 2,
      endLine: 8,
      before: lines.slice(1, 8).join("\n"),
      after: lines.slice(1, 8).join("\n").replace("line 5", "five"),
      findingId: "f1",
      source: "rule",
      diff: "",
      summary: "",
      followUps: [],
      verification: { parses: true, findingGone: true, newFindings: 0, verified: true },
    };
    writeFileSync(path.join(dir, "x.patch"), patchText(patch));
    git("apply", "x.patch");
    assert.equal(readFileSync(path.join(dir, "a.js"), "utf8"), lines.join("\r\n").replace("line 5", "five") + "\r\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
