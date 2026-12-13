/**
 * The numbers quoted on /limitations. Each one mirrors a constant in the engine or the API; the
 * comment names where. tests/limitations/facts.test.ts compares them with the real values, so
 * changing a limit without updating this file fails `npm test`.
 */
export const SCAN_FACTS = {
  /** src/engine/scan.ts DEFAULT_HISTORY_DEPTH; the clone depth in src/engine/fetch.ts. */
  historyCommits: 20,
  /** src/engine/fetch.ts cloneRepo: maxBytes default (150 MB on disk, .git included). */
  cloneMaxMB: 150,
  /** src/engine/fetch.ts MAX_TREE_ENTRIES: files a clone may check out. */
  maxTreeEntries: 200_000,
  /** src/engine/fetch.ts cloneRepo: timeoutMs default. */
  cloneTimeoutS: 60,
  /** src/server/scan/protocol.ts LIMITS.scanTimeoutMs (hosted scans). */
  scanTimeoutS: 120,
  /** src/engine/files.ts DEFAULTS. */
  maxFiles: 3000,
  maxTotalMB: 40,
  maxFileKB: 512,
  maxConfigKB: 128,
  /** src/engine/detectors/code/parse.ts MAX_FILE_BYTES: the code rules skip larger files. */
  maxCodeFileKB: 300,
  /** src/engine/scan.ts DEFAULT_CODE_BUDGET_MS and DEFAULT_FIX_BUDGET_MS. */
  codeBudgetS: 60,
  fixBudgetS: 20,
  /** src/engine/scan.ts MAX_LISTED_FINDINGS. */
  maxListedFindings: 500,
  /** src/engine/detectors/code/model.ts MAX_FINDINGS_PER_RULE_PER_FILE. */
  maxPerRulePerFile: 25,
  /** src/server/scan/protocol.ts LIMITS. */
  scansPerWindow: 5,
  globalScansPerWindow: 60,
  windowMin: 10,
  /** src/engine/fix/context.ts MAX_CONTEXT_BYTES: the code region sent to an AI provider. */
  aiContextKB: 6,
  /** src/server/github/protocol.ts FIX_PR_LIMITS. */
  prMaxPatches: 50,
  prMaxFileMB: 1,
  /** src/server/github/fix-pr.ts RECHECK_BUDGET_MS. */
  prRecheckS: 20,
} as const;
