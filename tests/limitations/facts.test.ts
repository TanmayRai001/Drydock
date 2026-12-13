/**
 * The /limitations page quotes the scanner's real limits. This keeps those numbers honest: each
 * one is compared with the constant it describes, so a limit can't change without the page.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { SCAN_FACTS as F } from "../../src/app/limitations/facts";
import { MAX_FINDINGS_PER_RULE_PER_FILE } from "../../src/engine/detectors/code/model";
import { MAX_FILE_BYTES } from "../../src/engine/detectors/code/parse";
import { MAX_CONTEXT_BYTES } from "../../src/engine/fix/context";
import { MAX_TREE_ENTRIES } from "../../src/engine/fetch";
import { DEFAULTS } from "../../src/engine/files";
import { MAX_LISTED_FINDINGS } from "../../src/engine/scan";
import { FIX_PR_LIMITS } from "../../src/server/github/protocol";
import { LIMITS } from "../../src/server/scan/protocol";

const KB = 1024;
const MB = 1024 * 1024;
const src = (p: string) => readFileSync(path.join(__dirname, "../..", p), "utf8");

/** Reads `NAME = <number expression>` from a source file for constants that aren't exported. */
function constIn(file: string, name: string): number {
  const m = new RegExp(`\\b${name}\\s*=\\s*([0-9_ *]+);`).exec(src(file));
  assert.ok(m, `${name} not found in ${file}`);
  return m[1]
    .split("*")
    .map((s) => Number(s.trim().replace(/_/g, "")))
    .reduce((a, b) => a * b, 1);
}

describe("/limitations numbers match the code", () => {
  it("history depth", () => {
    assert.equal(constIn("src/engine/scan.ts", "DEFAULT_HISTORY_DEPTH"), F.historyCommits);
    assert.match(src("src/engine/fetch.ts"), new RegExp(`opts\\.depth \\?\\? ${F.historyCommits}\\b`));
  });

  it("clone size and time", () => {
    const fetch = src("src/engine/fetch.ts");
    assert.match(fetch, new RegExp(`maxBytes = opts\\.maxBytes \\?\\? ${F.cloneMaxMB} \\* MB`));
    assert.match(fetch, new RegExp(`const timeoutMs = opts\\.timeoutMs \\?\\? ${F.cloneTimeoutS}_000`));
    assert.equal(LIMITS.scanTimeoutMs, F.scanTimeoutS * 1000);
    assert.equal(MAX_TREE_ENTRIES, F.maxTreeEntries);
  });

  it("file caps", () => {
    assert.equal(DEFAULTS.maxFiles, F.maxFiles);
    assert.equal(DEFAULTS.maxTotalBytes, F.maxTotalMB * MB);
    assert.equal(DEFAULTS.maxFileBytes, F.maxFileKB * KB);
    assert.equal(DEFAULTS.maxConfigBytes, F.maxConfigKB * KB);
    assert.equal(MAX_FILE_BYTES, F.maxCodeFileKB * KB);
  });

  it("time budgets and finding caps", () => {
    assert.equal(constIn("src/engine/scan.ts", "DEFAULT_CODE_BUDGET_MS"), F.codeBudgetS * 1000);
    assert.equal(constIn("src/engine/scan.ts", "DEFAULT_FIX_BUDGET_MS"), F.fixBudgetS * 1000);
    assert.equal(MAX_LISTED_FINDINGS, F.maxListedFindings);
    assert.equal(MAX_FINDINGS_PER_RULE_PER_FILE, F.maxPerRulePerFile);
  });

  it("hosted rate limits", () => {
    assert.equal(LIMITS.scansPerWindow, F.scansPerWindow);
    assert.equal(LIMITS.globalScansPerWindow, F.globalScansPerWindow);
    assert.equal(LIMITS.windowMs, F.windowMin * 60 * 1000);
  });

  it("AI region and Fix PR limits", () => {
    assert.equal(MAX_CONTEXT_BYTES, F.aiContextKB * KB);
    assert.equal(FIX_PR_LIMITS.maxPatches, F.prMaxPatches);
    assert.equal(FIX_PR_LIMITS.maxFileBytes, F.prMaxFileMB * MB);
    assert.equal(constIn("src/server/github/fix-pr.ts", "RECHECK_BUDGET_MS"), F.prRecheckS * 1000);
  });
});
