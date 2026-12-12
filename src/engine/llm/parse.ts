/**
 * Defensive parsing of a model's reply. The model saw untrusted code, so its output is untrusted
 * too: we extract one JSON object, take only the two expected string fields, cap sizes and drop
 * anything that tries to dismiss the finding or re-rate it.
 */
import { stripControl, truncate } from "./scrub";

export const MAX_REPLY_CHARS = 64_000;
export const MAX_EXPLANATION_CHARS = 800;
export const MAX_REPLACEMENT_CHARS = 16_000;

/**
 * Find the first balanced {...} that parses as JSON and has at least one of the expected fields.
 * Handles code fences, chatter before/after, and braces inside strings.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const s = text.slice(0, MAX_REPLY_CHARS);
  let tries = 0;
  for (let start = s.indexOf("{"); start >= 0 && tries < 50; start = s.indexOf("{", start + 1), tries++) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(s.slice(start, i + 1)) as unknown;
            if (v && typeof v === "object" && !Array.isArray(v) && ("replacement" in v || "explanation" in v)) {
              return v as Record<string, unknown>;
            }
          } catch {
            /* not JSON; try the next opening brace */
          }
          break;
        }
      }
    }
  }
  return null;
}

/** Phrases that would turn the explanation into a verdict on the finding. Detection is not the model's call. */
const DISMISSIVE =
  /\b(false[ -]positive|not (?:actually |really |truly |genuinely )?(?:a |an )?(?:real |actual |genuine |true )?(?:vulnerability|vulnerable|security (?:issue|problem|risk|bug)|exploitable|issue|bug|problem|risk)|no (?:real |actual )?(?:vulnerability|security (?:issue|risk|problem))|(?:the )?(?:original )?code is (?:already |perfectly |actually )?(?:safe|secure|fine)|nothing (?:needs )?to (?:be )?fix|(?:can ?not|can't|cannot) be exploited|(?:severity|risk) (?:is|should be) (?:low|lower|minor|negligible|none)|(?:low|minor|negligible)[ -](?:risk|severity) (?:issue|finding))/i;

export function sanitizeExplanation(raw: unknown): { text: string | null; dropped?: "dismissive" | "empty" } {
  if (typeof raw !== "string") return { text: null, dropped: "empty" };
  let t = stripControl(raw.slice(0, 8000));
  t = t
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/<\/?[a-z][^>]*>/gi, "") // tags would only ever show as literal text; drop them
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return { text: null, dropped: "empty" };
  if (DISMISSIVE.test(t)) return { text: null, dropped: "dismissive" };
  return { text: truncate(t, MAX_EXPLANATION_CHARS) };
}

/** Remove a wrapping ``` fence and echoed "12 | " line-number prefixes. */
export function cleanReplacement(raw: string): string {
  let r = raw.replace(/\r\n?/g, "\n");
  const fence = /^\s*```[\w-]*\n([\s\S]*?)\n?```\s*$/.exec(r);
  if (fence) r = fence[1];
  const lines = r.split("\n");
  const numbered = /^\s*\d+\s?\|\s?/;
  const nonEmpty = lines.filter((l) => l.trim());
  if (nonEmpty.length > 0 && nonEmpty.every((l) => numbered.test(l))) {
    r = lines.map((l) => l.replace(/^\s*\d+ \| ?|^\s*\d+\|/, "")).join("\n");
  }
  return r;
}

export type ReplacementCheck = { ok: true; code: string } | { ok: false; reason: string };

export function checkReplacement(raw: unknown, original: string): ReplacementCheck {
  if (typeof raw !== "string") return { ok: false, reason: "The AI didn't return replacement code." };
  if (raw.length > MAX_REPLACEMENT_CHARS * 2) return { ok: false, reason: "The AI's replacement was far larger than the original code." };
  const code = stripControl(cleanReplacement(raw)); // keeps tabs and newlines
  if (!code.trim()) return { ok: false, reason: "The AI returned empty replacement code." };
  const limit = Math.min(MAX_REPLACEMENT_CHARS, Math.max(original.length * 3, original.length + 2000));
  if (code.length > limit) return { ok: false, reason: "The AI's replacement was far larger than the original code." };
  if (code.trim() === original.trim()) return { ok: false, reason: "The AI returned the code unchanged." };
  if (/^\s*(?:\/\/|#)?\s*\.\.\.\s*$/m.test(code) || /\/\/\s*\.\.\.\s*(?:rest|existing|unchanged)/i.test(code)) {
    return { ok: false, reason: "The AI left out part of the code." };
  }
  return { ok: true, code };
}

export interface ParsedReply {
  /** False when no usable JSON object was found at all. */
  ok: boolean;
  explanation: string | null;
  replacement: ReplacementCheck | null;
  explanationDropped?: "dismissive" | "empty";
}

export function parseModelReply(text: string, originalCode: string): ParsedReply {
  const obj = typeof text === "string" ? extractJsonObject(text) : null;
  if (!obj) return { ok: false, explanation: null, replacement: null };
  // Only these two fields are read. "severity", "falsePositive", "verified" and the like are ignored.
  const exp = sanitizeExplanation(obj.explanation);
  return {
    ok: true,
    explanation: exp.text,
    explanationDropped: exp.dropped,
    replacement: checkReplacement(obj.replacement, originalCode),
  };
}
