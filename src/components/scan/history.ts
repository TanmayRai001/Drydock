/** Remembers the last score of each repository in this browser, so a new scan can be compared. */
import type { ScanResult } from "@/engine/types";

export interface ScanSummary {
  score: number;
  /** Findings outside test code. */
  findings: number;
  commit?: string;
}

type Store = Pick<Storage, "getItem" | "setItem">;

const keyFor = (target: string) => `drydock:last:${target}`;

export function summarize(result: ScanResult): ScanSummary {
  return { score: result.score, findings: result.findings.filter((f) => !f.inTestCode).length, commit: result.commit };
}

/**
 * Save this scan's numbers (nothing else: no code, no findings) and return the ones it replaces.
 * Storage can be unavailable or hold anything, so a bad value just means "no earlier scan".
 */
export function swapLastScan(store: () => Store, result: ScanResult): ScanSummary | null {
  let previous: ScanSummary | null = null;
  try {
    const s = store();
    const v = JSON.parse(s.getItem(keyFor(result.target)) ?? "null") as Partial<ScanSummary> | null;
    if (v && Number.isFinite(v.score) && Number.isFinite(v.findings)) {
      previous = { score: v.score!, findings: v.findings!, commit: typeof v.commit === "string" ? v.commit : undefined };
    }
    s.setItem(keyFor(result.target), JSON.stringify(summarize(result)));
  } catch {
    /* private mode, blocked or corrupt storage */
  }
  return previous;
}

export function compareScans(previous: ScanSummary, now: ScanSummary): string {
  const diff = now.score - previous.score;
  const change = diff > 0 ? `up ${diff}` : diff < 0 ? `down ${-diff}` : "no change";
  return `Score ${previous.score} → ${now.score} (${change}). Warnings ${previous.findings} → ${now.findings}.`;
}
