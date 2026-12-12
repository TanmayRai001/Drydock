import { SEVERITY_ORDER, type Finding, type ScanResult } from "@/engine/types";
import { patchText } from "@/components/fix/diff";
import { isVerified, knownLines, orderFollowUps } from "@/components/fix/lib";
import { GITHUB_REPO_URL, SEVERITY_LABEL, formatDate, formatDuration, repoName, ruleText, scoredCounts, shortSha, sortFindings } from "./lib";

/** Escape characters that would change meaning in inline Markdown. */
function md(text: string): string {
  return text.replace(/([\\`*_[\]<>|#])/g, "\\$1").replace(/\r?\n/g, " ");
}

/**
 * Inline code that cannot be broken out of: file names come from the scanned repository and
 * may contain backticks (legal in git paths), which would otherwise end the code span and let
 * the rest render as Markdown (links, images) wherever the report is pasted.
 */
function inlineCode(text: string): string {
  const t = text.replace(/\r?\n/g, " ");
  const longest = Math.max(0, ...Array.from(t.matchAll(/`+/g), (m) => m[0].length));
  const ticks = "`".repeat(longest + 1);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  return `${ticks}${pad}${t}${pad}${ticks}`;
}

/** A fence longer than any backtick run inside the code, so snippets can't break out. */
function fence(code: string): string {
  const longest = Math.max(0, ...Array.from(code.matchAll(/`+/g), (m) => m[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

function langFor(file: string): string {
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  if (["js", "mjs", "cjs", "jsx"].includes(ext)) return "js";
  if (["ts", "mts", "cts", "tsx"].includes(ext)) return "ts";
  if (ext === "json") return "json";
  if (ext.startsWith("env") || file.includes(".env")) return "dotenv";
  return "";
}

function findingBlock(f: Finding): string {
  const t = ruleText(f);
  const out: string[] = [];
  const tags = [SEVERITY_LABEL[f.severity], f.confidence === "medium" ? "Needs review" : null, f.inTestCode ? "Test code" : null]
    .filter(Boolean)
    .join(" · ");
  out.push(`### ${md(f.title)}`, "", `**${tags}** · ${inlineCode(`${f.file}:${f.line}`)}`, "");
  out.push(`**What could happen:** ${md(t.blastRadius)}`, "");
  out.push(`**Why this is unsafe:** ${md(t.why)}`, "");
  out.push(`**How to fix:** ${md(t.fix)}`, "");
  if (f.commit) {
    out.push(
      `**Found in git history:** commit ${inlineCode(shortSha(f.commit.sha))} · ${md(formatDate(f.commit.date))} · ${md(f.commit.message)}`,
      "",
      "Deleted later, still readable in git history — rotate this key.",
      "",
    );
  }
  if (f.snippet.length) {
    const width = String(f.snippet[f.snippet.length - 1].n).length;
    const code = f.snippet.map((l) => `${l.hit ? ">" : " "} ${String(l.n).padStart(width)} | ${l.text}`).join("\n");
    const fen = fence(code);
    out.push(`${fen}${langFor(f.file)}`, code, fen, "");
  }
  if (f.flow?.length) {
    out.push("**Attack path** (traced inside one function):", "");
    f.flow.forEach((s, i) => {
      const kind = s.kind === "source" ? "Source" : s.kind === "sink" ? "Sink" : "Step";
      out.push(`${i + 1}. ${kind}: ${md(s.label)} (line ${s.line}) — ${inlineCode(s.code)}`);
    });
    out.push("");
  }
  if (isVerified(f.patch)) out.push(...patchBlock(f));
  if (f.evidence) out.push(`Evidence: ${inlineCode(f.evidence)}`, "");
  if (t.cwe) out.push(`<sub>${md(t.cwe)}</sub>`, "");
  return out.join("\n");
}

/** A verified patch as a ```diff block (fence longer than any backtick run inside) plus its follow-ups. */
function patchBlock(f: Finding): string[] {
  const p = f.patch!;
  const out: string[] = [];
  const source = p.source === "ai" ? "AI draft, verified" : "rule template";
  out.push(`**Verified fix** (${source}; re-scan clean: parses, finding gone, no new issues)${p.summary ? `: ${md(p.summary)}` : ""}`, "");
  const { first, rest } = orderFollowUps(f, p.followUps ?? []);
  if (first) out.push(`**Do this first:** ${md(first)}`, "");
  const diff = patchText(p, knownLines(f)).replace(/\n$/, "");
  if (diff) {
    const fen = fence(diff);
    out.push(`${fen}diff`, diff, fen, "");
  }
  if (rest.length) {
    out.push("**You still need to:**", "");
    for (const item of rest) out.push(`- [ ] ${md(item)}`);
    out.push("");
  }
  return out;
}

export function buildMarkdown(result: ScanResult, label?: string): string {
  const name = repoName(result);
  const lines: string[] = [];
  const scored = result.findings.filter((f) => !f.inTestCode);
  const tests = result.findings.filter((f) => f.inTestCode);
  const byId = new Map(result.findings.map((f) => [f.id, f]));

  lines.push(`# Shipcheck report: ${md(name)}`, "");
  if (label) lines.push(`_${md(label)}_`, "");
  lines.push(
    `- Repository: ${GITHUB_REPO_URL.test(result.target) ? result.target : inlineCode(result.target)}`,
    ...(result.commit ? [`- Commit: ${inlineCode(shortSha(result.commit))}`] : []),
    `- Score: **${result.score}/100 (grade ${result.grade})**`,
    `- Verified fixes: ${result.findings.filter((f) => isVerified(f.patch)).length} of ${result.findings.length} findings`,
    `- Scanned ${result.stats.filesScanned} files (${result.stats.filesSkipped} skipped) and ${result.stats.commitsScanned} commits in ${formatDuration(result.stats.durationMs)}`,
    "",
  );

  lines.push("## Severity breakdown", "", "| Severity | Findings |", "| --- | ---: |");
  const counts = scoredCounts(result);
  for (const s of SEVERITY_ORDER) lines.push(`| ${SEVERITY_LABEL[s]} | ${counts[s]} |`);
  if (tests.length) lines.push("", `${tests.length} more in test code (shown, not scored).`);
  lines.push("");

  lines.push("## How the score was calculated", "");
  if (result.deductions.length) {
    lines.push("Every repository starts at 100. Each rule that fires deducts points:", "", "| Rule | Findings | Points |", "| --- | ---: | ---: |");
    for (const d of result.deductions) lines.push(`| ${md(d.title)} | ${d.count} | −${d.points} |`);
    lines.push(`| **Score** | | **${result.score}** |`);
  } else {
    lines.push("No deductions: no scored findings.");
  }
  lines.push("");

  const top = result.topIds.map((id) => byId.get(id)).filter((f): f is Finding => Boolean(f));
  if (top.length) {
    lines.push("## Fix these first", "");
    top.forEach((f, i) =>
      lines.push(
        `${i + 1}. **${md(f.title)}** (${SEVERITY_LABEL[f.severity]}) — ${inlineCode(`${f.file}:${f.line}`)}${isVerified(f.patch) ? " · verified fix below" : ""}`,
      ),
    );
    lines.push("");
  }

  lines.push("## All findings", "");
  if (!result.findings.length) {
    lines.push("No issues found by these rules. Shipcheck runs a small set of high-precision rules; a clean result is not a guarantee that the code is secure.", "");
  }
  for (const f of sortFindings(scored)) lines.push(findingBlock(f));
  if (tests.length) {
    lines.push("## In test code (not scored)", "");
    for (const f of sortFindings(tests)) lines.push(findingBlock(f));
  }

  if (result.notes.length) {
    lines.push("## Notes", "");
    for (const n of result.notes) lines.push(`- ${md(n)}`);
    lines.push("");
  }
  lines.push("---", "Generated by Shipcheck. Secrets are redacted.");
  return lines.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}
