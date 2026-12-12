import { codeTemplate } from "./code";
import { commandTemplate } from "./command";
import { corsTemplate, jwtTemplate, sessionTemplate, weakHashTemplate } from "./config";
import { nosqlTemplate } from "./nosql";
import { sqlTemplate } from "./sql";
import type { Template } from "./types";
import { dangerousHtmlTemplate, pathTemplate, redirectTemplate, reflectedTemplate } from "./web";

export type { Template, TemplateCtx, TemplateResult } from "./types";

/**
 * Deterministic templates by rule id. Rules not listed get a fix prompt only. secret.* findings never
 * get a patch: the redacted value in `before` could never match the real file, and the real fix is
 * rotating the key (their fix prompt says so first).
 */
export const TEMPLATES: Record<string, Template> = {
  "inject.sql": sqlTemplate,
  "inject.code": codeTemplate,
  "inject.nosql": nosqlTemplate,
  "inject.command": commandTemplate,
  "xss.dangerous-html": dangerousHtmlTemplate,
  "xss.reflected": reflectedTemplate,
  "redirect.open": redirectTemplate,
  "path.traversal": pathTemplate,
  "auth.jwt": jwtTemplate,
  "config.insecure-session": sessionTemplate,
  "config.cors": corsTemplate,
  "crypto.weak-password-hash": weakHashTemplate,
};
