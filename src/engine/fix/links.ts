/**
 * Finds the app's own links that go through an open redirect, such as
 * <a href="/learn?url=https://www.example.org/">. A fix that only allows same-site paths would
 * break those links, so the redirect template allows exactly these addresses, or warns about them.
 *
 * Reads text only. The files come from the scanned repository, so every loop here is bounded.
 */

export interface TextFile {
  path: string;
  content: string;
}

export interface RedirectLinks {
  /** Full addresses in real links to this route: safe to allow by exact match. */
  allowed: { url: string; where: string }[];
  /** Places whose address can't be read off the page (built from a variable, or not a plain link). */
  unclear: string[];
}

const MAX_HITS = 500;
const MAX_URL = 500;
/** URL characters that need no escaping anywhere we print them. */
const PLAIN_URL = /^(?:https?:)?\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;
/** The text just before the route path when it sits in a link's address attribute. */
const IN_LINK = /<[a-zA-Z][^<>]{0,400}?\s(?:href|to)\s*=\s*\{?\s*["'`](?:\/(?!\/)[\w\-./]*)?$/;
const DYNAMIC = /\{\{|\$\{|#\{|<%/;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Blanks out HTML and template comments, keeping every offset and line number. One pass each. */
function withoutComments(text: string): string {
  let out = text;
  for (const [open, close] of [["<!--", "-->"], ["{#", "#}"]]) {
    const parts: string[] = [];
    let from = 0;
    for (;;) {
      const a = out.indexOf(open, from);
      const b = a < 0 ? -1 : out.indexOf(close, a + open.length);
      if (b < 0) break;
      const end = b + close.length;
      parts.push(out.slice(from, a), out.slice(a, end).replace(/[^\n]/g, " "));
      from = end;
    }
    if (parts.length > 0) out = parts.join("") + out.slice(from);
  }
  return out;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

function isPlainExternal(url: string): boolean {
  if (url.length > MAX_URL || !PLAIN_URL.test(url)) return false;
  try {
    const u = new URL(url, "http://same-site.invalid");
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Links to `route` (e.g. "/learn"; null when unknown) whose query parameter `param` holds an
 * outside address. With an unknown route nothing is allowed, only reported as unclear.
 */
export function redirectLinks(route: string | null, param: string, files: TextFile[]): RedirectLinks {
  const allowed = new Map<string, string>();
  const unclear = new Set<string>();
  const path = route ? route.split("/").map((s) => (s.startsWith(":") ? "[^/?#\"'`\\s<>]{1,100}" : escapeRe(s))).join("/").replace(/\/$/, "") + "/?" : "";
  const re = new RegExp(`${path}\\?([^"'\`\\s<>]{0,1000})`, "g");
  let hits = 0;
  for (const f of files) {
    if (!f.content.includes(`${param}=`)) continue;
    const text = withoutComments(f.content);
    for (const m of text.matchAll(re)) {
      const pair = m[1].split(/&amp;|&/).find((p) => p.startsWith(`${param}=`));
      if (pair === undefined) continue;
      if (++hits > MAX_HITS) return { allowed: [...allowed].map(([url, where]) => ({ url, where })), unclear: [...unclear] };
      const at = m.index;
      const where = `${f.path}:${text.slice(0, at).split("\n").length}`;
      const raw = pair.slice(param.length + 1);
      const next = text.slice(at + m[0].length, at + m[0].length + 8);
      if (DYNAMIC.test(raw) || (raw === "" && (/^<%/.test(next) || /^["'`]\s*\+/.test(next)))) {
        unclear.add(where);
        continue;
      }
      const url = decode(raw);
      if (!/^(?:https?:)?\/\//i.test(url)) continue;
      const inLink = IN_LINK.test(text.slice(Math.max(0, at - 500), at));
      if (route && inLink && isPlainExternal(url)) {
        if (!allowed.has(url)) allowed.set(url, where);
      } else if (inLink || /\.[cm]?[jt]sx?$/.test(f.path)) unclear.add(where);
      // Otherwise it is text on a page (for example a tutorial showing an attack), not a link.
    }
  }
  return { allowed: [...allowed].map(([url, where]) => ({ url, where })), unclear: [...unclear] };
}
