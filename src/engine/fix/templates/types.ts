import type * as t from "@babel/types";
import type { Finding, SourceFile } from "../../types";
import type { Style } from "../ast";
import type { Edit } from "../edit";

export interface TemplateCtx {
  file: SourceFile;
  content: string;
  ast: t.File;
  finding: Finding;
  style: Style;
  /** Every scanned file, e.g. to look up package.json dependencies. */
  files: SourceFile[];
}

export interface TemplateResult {
  edits: Edit[];
  /** One or two plain sentences on what changes. */
  summary: string;
  followUps: string[];
}

/** A deterministic fix. Returns null whenever it is not confident the rewrite is right. */
export type Template = (ctx: TemplateCtx) => TemplateResult | null;
