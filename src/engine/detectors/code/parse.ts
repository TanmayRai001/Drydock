import { parse, type ParserPlugin } from "@babel/parser";
import type * as t from "@babel/types";
import type { SourceFile } from "../../types";

/** Files larger than this are skipped (generated or bundled code). */
export const MAX_FILE_BYTES = 300 * 1024;
/** Average characters per line above which a file is treated as minified. */
const MAX_AVG_LINE = 300;

const VENDOR_PATH = /(^|\/)(node_modules|vendor|vendors|third[-_]party|bower_components|dist|build|out|\.next|coverage)\/|\.min\.[cm]?js$|\.bundle\.js$|-min\.js$/i;
const CODE_EXT = /\.([cm]?[jt]sx?)$/i;

export type SkipReason = "not-code" | "vendor" | "too-large" | "minified" | "parse-error";

/** Decide whether a file should be parsed at all. Returns a reason when it should be skipped. */
export function skipReason(file: SourceFile): SkipReason | null {
  if (file.kind !== "code" || !CODE_EXT.test(file.path)) return "not-code";
  if (VENDOR_PATH.test(file.path)) return "vendor";
  if (file.content.length > MAX_FILE_BYTES) return "too-large";
  const lines = file.content.split("\n").length;
  if (file.content.length > 2000 && file.content.length / lines > MAX_AVG_LINE) return "minified";
  return null;
}

function pluginSets(path: string): ParserPlugin[][] {
  const ext = (CODE_EXT.exec(path)?.[1] ?? "js").toLowerCase();
  if (ext === "ts" || ext === "mts" || ext === "cts") {
    return [["typescript", "decorators-legacy"], ["typescript"]];
  }
  if (ext === "tsx") return [["typescript", "jsx", "decorators-legacy"], ["typescript", "jsx"]];
  // .js / .jsx / .mjs / .cjs: JSX first; some older projects use Flow annotations in .js files.
  return [["jsx", "decorators-legacy"], ["jsx", "flow"], ["typescript", "decorators-legacy"]];
}

/** Parse a source file with error recovery. Returns null if every parser configuration throws. */
export function parseSource(path: string, content: string): t.File | null {
  for (const plugins of pluginSets(path)) {
    try {
      return parse(content, {
        sourceType: "unambiguous",
        errorRecovery: true,
        allowReturnOutsideFunction: true,
        allowImportExportEverywhere: true,
        allowAwaitOutsideFunction: true,
        allowSuperOutsideMethod: true,
        allowUndeclaredExports: true,
        plugins,
      }) as unknown as t.File;
    } catch {
      // try the next plugin set
    }
  }
  return null;
}
