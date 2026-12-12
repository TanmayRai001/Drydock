export type Severity = "critical" | "high" | "medium" | "low";

export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low"];

/** One line of source shown with a finding. */
export interface SnippetLine {
  n: number;
  text: string;
  hit: boolean;
}

/** A step in a traced flow, e.g. user input -> variable -> dangerous call. */
export interface FlowStep {
  kind: "source" | "pass" | "sink";
  label: string;
  line: number;
  code: string;
}

export interface Finding {
  id: string;
  ruleId: string;
  severity: Severity;
  title: string;
  file: string;
  line: number;
  snippet: SnippetLine[];
  /** Short machine evidence, already redacted for secrets. */
  evidence?: string;
  /** Present when the engine traced user input into the sink inside one function. */
  flow?: FlowStep[];
  /** Commit info for history findings. */
  commit?: { sha: string; date: string; message: string };
  /** Findings in tests, fixtures or examples are shown but not scored. */
  inTestCode: boolean;
  confidence: "high" | "medium";
}

export interface ScoreDeduction {
  ruleId: string;
  title: string;
  count: number;
  points: number;
}

export interface ScanStats {
  filesScanned: number;
  filesSkipped: number;
  commitsScanned: number;
  durationMs: number;
  truncated: boolean;
}

export interface ScanResult {
  target: string;
  commit?: string;
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  deductions: ScoreDeduction[];
  counts: Record<Severity, number>;
  /** The three findings to fix first. */
  topIds: string[];
  findings: Finding[];
  stats: ScanStats;
  notes: string[];
}

/** A file the engine has read and decided to scan. */
export interface SourceFile {
  /** Path relative to the scan root, always with forward slashes. */
  path: string;
  /** Absolute path on disk. */
  abs: string;
  content: string;
  /** True for tests, fixtures, examples, mocks, docs. */
  inTestCode: boolean;
  kind: "code" | "env" | "config";
}

/** Everything a detector receives. Detectors never touch the network and never execute code. */
export interface ScanContext {
  root: string;
  files: SourceFile[];
  /** True when root is a git checkout whose history may be read. */
  hasGit: boolean;
  /** How many recent commits the history detector may read. */
  historyDepth: number;
}

export type Detector = (ctx: ScanContext) => Promise<Finding[]> | Finding[];

/** Plain-English explanation attached to every rule. */
export interface RuleInfo {
  id: string;
  title: string;
  severity: Severity;
  /** One or two sentences: what an attacker can actually do. No jargon. */
  blastRadius: string;
  /** Why the code is unsafe, for a developer who did not write it. */
  why: string;
  /** Concrete fix in words (code patches come in a later phase). */
  fix: string;
  /** e.g. "CWE-89". Shown as a footnote only. */
  cwe: string;
  /** Short label for the family, e.g. "Secrets", "Injection". */
  family: string;
}

export interface ScanOptions {
  historyDepth?: number;
  maxFiles?: number;
  signal?: AbortSignal;
  /** Time budget for the code checks in milliseconds (default 60 s). */
  codeBudgetMs?: number;
  /** Called as the scan moves through its stages, so the UI can show real progress. */
  onProgress?: (stage: ScanStage, detail?: string) => void;
}

export type ScanStage = "validate" | "clone" | "files" | "secrets" | "history" | "code" | "score" | "done";
