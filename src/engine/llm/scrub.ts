/**
 * Text hygiene for anything that crosses the AI boundary: provider error messages going to the
 * client, and model output going to the UI.
 */

// Shapes of credentials that providers sometimes echo back (partially masked or not).
const KEY_SHAPES: RegExp[] = [
  /\bsk-[A-Za-z0-9_*.-]{6,}/g, // OpenAI, Anthropic (sk-ant-...), many compatible hosts
  /\b(?:gsk|xai|pplx|hf|nvapi|fw|tgp)_[A-Za-z0-9_*.-]{6,}/g, // other common provider prefixes
  /\bAIza[0-9A-Za-z_*-]{10,}/g, // Google API keys
  /\b[Bb]earer\s+[A-Za-z0-9._~+/*=-]{6,}/g,
  /\b(?:api[_-]?key|x-api-key|authorization|token)\s*[:=]\s*["']?[A-Za-z0-9._~+/*=-]{6,}/gi,
];

/**
 * Remove every known secret (the user's key), any long fragment of it, and anything shaped like
 * a credential. Use on every string that came from a provider before it leaves the server.
 */
export function scrubSecrets(text: string, secrets: (string | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 4) continue;
    out = out.split(s).join("[redacted]");
    // Providers often echo a masked key with the first or last few characters kept.
    if (s.length >= 16) {
      for (const frag of [s.slice(0, 10), s.slice(-8)]) out = out.split(frag).join("[redacted]");
    }
  }
  for (const re of KEY_SHAPES) out = out.replace(re, "[redacted]");
  return out;
}

/** Control characters (except tab and newline) and bidi overrides that could disguise text. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

export function stripControl(text: string): string {
  return text.replace(CONTROL, "");
}

/** One line of plain text, at most `max` characters, cut at a word boundary. */
export function oneLine(text: string, max: number): string {
  const flat = stripControl(text).replace(/\s+/g, " ").trim();
  return truncate(flat, max);
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "") + "…";
}
