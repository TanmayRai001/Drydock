import { RULES } from "@/engine/rules/catalog";
import type { Placement } from "./apply";
import type { ValidPatch } from "./validate";

/**
 * Pull request title, body and commit message.
 *
 * Everything that came from the request (file paths, summaries, follow-ups, notes, the title)
 * is untrusted: a scanned repository controls its file names, and AI-drafted summaries can be
 * steered by repository content. So:
 * - file paths and rule ids go in inline code spans whose fence is longer than any backtick
 *   run in the text (GitHub renders no HTML, mentions or references inside code spans);
 * - prose is flattened to one line, HTML-escaped, Markdown-escaped, and @mentions, #123
 *   references and autolinks are broken with a zero-width joiner so nobody is pinged and no
 *   other issue gets a cross-reference.
 */

const ZWJ = "\u200d";
const MAX_BODY_CHARS = 60_000; // GitHub's limit is 65,536

/** One line, no control characters, at most `max` characters. */
function flatten(text: string, max: number): string {
  const s = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

/** Break @mentions, #123 / GH-123 references and URL autolinks without changing how text reads. */
export function neutralizeMentions(text: string): string {
  return text
    .replace(/@(?=[A-Za-z0-9_-])/g, `@${ZWJ}`)
    .replace(/#(?=\d)/g, `#${ZWJ}`)
    .replace(/\bGH-(?=\d)/gi, (m) => `${m.slice(0, 2)}${ZWJ}-`)
    .replace(/:\/\//g, `:${ZWJ}//`)
    .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}${ZWJ}.`);
}

/** Untrusted prose for a Markdown body: one line, HTML and Markdown escaped, mentions broken. */
export function escapeMarkdown(text: string, max = 500): string {
  const flat = neutralizeMentions(flatten(text, max));
  return flat
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\`*_[\]()#!|~{}$+\-.]/g, (c) => `\\${c}`);
}

/** Untrusted text as an inline code span that it cannot break out of. */
export function inlineCode(text: string, max = 400): string {
  const flat = flatten(text, max);
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") || flat === "" ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

export function defaultTitle(n: number): string {
  return `Fix ${n} security ${n === 1 ? "issue" : "issues"} found by Shipcheck`;
}

export function buildTitle(n: number, custom?: string): string {
  return custom ? neutralizeMentions(flatten(custom, 200)) : defaultTitle(n);
}

function ruleLabel(ruleId?: string): string | null {
  if (!ruleId) return null;
  const r = RULES[ruleId];
  return r ? `${r.title} (${inlineCode(r.id)})` : inlineCode(ruleId);
}

function ruleTitlePlain(ruleId?: string): string {
  const r = ruleId ? RULES[ruleId] : undefined;
  return r ? r.title : "security fix";
}

const ROTATE = /rotat|revok|regenerat|invalidat/i;

/** Follow-ups for a patch; secret fixes always get a "rotate the key" item. */
export function followUpsFor(p: ValidPatch): string[] {
  const items = p.followUps.map((f) => f.trim()).filter(Boolean);
  if (p.ruleId?.startsWith("secret.") && !items.some((f) => ROTATE.test(f))) {
    items.unshift("Rotate the key: revoke it with the provider and issue a new one. Removing it from the code does not un-leak it.");
  }
  return items;
}

export interface BodyContext {
  patches: ValidPatch[];
  placements: Map<string, Placement>;
  baseBranch: string;
  headSha: string;
  scannedCommit?: string;
}

function patchSection(p: ValidPatch, index: number, placement?: Placement): string {
  const start = placement?.startLine ?? p.startLine;
  const end = placement?.endLine ?? p.endLine;
  const range = start === end ? `line ${start}` : `lines ${start}-${end}`;
  const out: string[] = [];
  out.push(`### ${index}. ${inlineCode(p.file)} (${range})`);
  out.push("");
  const rule = ruleLabel(p.ruleId);
  if (rule) out.push(`- **Rule:** ${rule}`);
  out.push(`- **What changed:** ${p.summary.trim() ? escapeMarkdown(p.summary, 600) : "See the diff for this file."}`);
  const source = p.source === "ai" ? "drafted by an AI model" : "Shipcheck rule template";
  // The server re-ran these checks on the whole file at the base commit (src/engine/fix/recheck.ts);
  // the request's own verification flags and notes are not repeated here.
  out.push(`- **Verification:** parses ✅ · issue gone on re-scan ✅ · new issues in the file: 0 ✅ (${source}; re-checked on the whole file at the base commit)`);
  if (placement?.relocated) out.push(`- The code had moved since the scan; the exact original lines were found at ${range} and replaced there.`);
  const follow = followUpsFor(p);
  if (follow.length) {
    out.push("");
    out.push("**Still to do**");
    out.push("");
    for (const f of follow) out.push(`- [ ] ${escapeMarkdown(f, 300)}`);
  }
  return out.join("\n");
}

export function buildBody(ctx: BodyContext): string {
  const n = ctx.patches.length;
  const head: string[] = [];
  head.push(
    `Shipcheck found ${n} security ${n === 1 ? "issue" : "issues"} in this repository and prepared a fix for ${n === 1 ? "it" : "each"}. ` +
      "Before opening this pull request, Shipcheck **re-scanned every patched file** as it is on the base commit: it still parses, the issue is no longer reported, and no new issue appeared in that file.",
  );
  head.push("");
  head.push("> [!IMPORTANT]");
  head.push("> Verification by re-scan is not a test suite. Review each change and run your tests before merging.");
  const anyFollow = ctx.patches.some((p) => followUpsFor(p).length > 0);
  if (anyFollow) {
    head.push(">");
    head.push("> Some fixes need work outside the code (for example rotating a leaked key). They are listed as checklists below.");
  }
  head.push("");
  const shortHead = ctx.headSha.slice(0, 7);
  if (ctx.scannedCommit && !ctx.headSha.startsWith(ctx.scannedCommit)) {
    head.push(
      `Scanned at ${inlineCode(ctx.scannedCommit.slice(0, 12))}; applied to ${inlineCode(shortHead)}, the current head of ${inlineCode(ctx.baseBranch)}, after checking that the original code is still there.`,
    );
  } else {
    head.push(`Based on ${inlineCode(shortHead)}, the head of ${inlineCode(ctx.baseBranch)}.`);
  }
  head.push("");
  head.push("## Fixes");

  const tail = [
    "",
    "---",
    "<sub>Opened by Shipcheck with a GitHub token supplied for this one request. Shipcheck does not store tokens.</sub>",
  ].join("\n");

  let body = head.join("\n");
  for (let i = 0; i < n; i++) {
    const section = "\n\n" + patchSection(ctx.patches[i], i + 1, ctx.placements.get(ctx.patches[i].findingId));
    if (body.length + section.length + tail.length + 200 > MAX_BODY_CHARS) {
      body += `\n\n…and ${n - i} more ${n - i === 1 ? "fix" : "fixes"}. See the commit for the full list.`;
      break;
    }
    body += section;
  }
  return body + "\n" + tail;
}

/** Plain-text commit message: subject line, then one line per fix. */
export function buildCommitMessage(title: string, patches: ValidPatch[], placements: Map<string, Placement>): string {
  const lines = patches.map((p) => {
    const at = placements.get(p.findingId)?.startLine ?? p.startLine;
    const summary = p.summary.trim() ? ` - ${neutralizeMentions(flatten(p.summary, 160))}` : "";
    return `- ${neutralizeMentions(flatten(p.file, 200))}:${at}: ${ruleTitlePlain(p.ruleId)}${summary}`;
  });
  return [
    neutralizeMentions(flatten(title, 200)),
    "",
    ...lines,
    "",
    "Shipcheck re-scanned each patched file before committing: it parses, the issue is gone",
    "and no new finding appeared in the file.",
    "Review the changes and run your tests before merging.",
  ].join("\n");
}
