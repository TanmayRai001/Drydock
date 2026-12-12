// CONTRACT (implemented by the patch-engine work). Signatures are fixed; bodies are stubs.
import type { Finding, Patch, PatchVerification, SourceFile } from "../types";

/**
 * Re-check a patched version of `file`: parse it, re-run the code rules, and compare with
 * the original findings for that file. Never executes code.
 */
export function verifyPatch(_file: SourceFile, _patchedContent: string, _finding: Finding): PatchVerification {
  return { parses: false, findingGone: false, newFindings: 0, verified: false, note: "not implemented" };
}

/**
 * For each finding, attach `context`, `fixPrompt` and, where a deterministic template exists
 * and verifies, `patch` (source "rule"). Returns new finding objects; never throws.
 */
export function attachFixes(_files: SourceFile[], findings: Finding[]): Finding[] {
  return findings;
}

/** Build a Patch from an AI-proposed replacement of the finding's context region, then verify it. */
export function patchFromReplacement(
  _finding: Finding,
  _replacementCode: string,
  _source: Patch["source"],
): Patch | null {
  return null;
}
