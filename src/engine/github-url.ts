/**
 * The one parser for GitHub repository URLs. Pure string logic with no imports, so the API,
 * the engine and the browser form all share the same definition of a scannable URL.
 *
 * URLs are parsed by hand against a strict allow-list (no `new URL()` normalisation tricks
 * such as percent-encoding, backslashes, `..`, credentials or ports).
 */

export interface ParsedRepo {
  owner: string;
  repo: string;
  /** Always https://github.com/<owner>/<repo>.git */
  cloneUrl: string;
  /** Canonical web URL, https://github.com/<owner>/<repo> */
  webUrl: string;
}

export type ParseResult = ({ ok: true } & ParsedRepo) | { ok: false; message: string };

// GitHub usernames: alphanumerics and single hyphens, no leading/trailing hyphen, 1-39 chars.
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
// Branch names in a /tree/<branch> suffix. We only validate and drop them.
const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,255}$/;

export const GITHUB_URL_HINT = "Paste a public GitHub repository link like https://github.com/owner/repo.";
const HINT = GITHUB_URL_HINT;

function fail(message: string): ParseResult {
  return { ok: false, message };
}

/**
 * Accepts only https://github.com/<owner>/<repo>, optionally followed by `.git`,
 * a trailing slash, or a `/tree/<branch>` path (normalised away).
 */
export function parseGitHubUrl(input: string): ParseResult {
  if (typeof input !== "string") return fail(HINT);
  const s = input.trim();
  if (!s) return fail(HINT);
  if (s.length > 400) return fail("That link is too long to be a GitHub repository URL.");
  // Any whitespace or control character inside the URL is suspicious.
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return fail("The link contains spaces or invisible characters. " + HINT);

  const lower = s.toLowerCase();
  if (lower.startsWith("http://")) return fail("Only https:// links are accepted. " + HINT);
  if (lower.startsWith("git@") || lower.startsWith("ssh://") || lower.startsWith("git://")) {
    return fail("SSH and git:// links are not supported. " + HINT);
  }
  if (lower.startsWith("file:") || s.startsWith("/") || s.startsWith(".") || s.startsWith("~")) {
    return fail("Local paths are not accepted here. " + HINT);
  }
  if (!lower.startsWith("https://")) return fail(HINT);

  const rest = s.slice("https://".length);
  // Characters that enable credential smuggling, ports, queries, fragments or encoding tricks.
  if (rest.includes("@")) return fail("Links with a username or password are not accepted. " + HINT);
  if (/[?#]/.test(rest)) return fail("Remove the ?query or #fragment from the link. " + HINT);
  if (/[%\\]/.test(rest)) return fail("The link contains encoded or unusual characters. " + HINT);

  const slash = rest.indexOf("/");
  const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
  if (host.includes(":")) return fail("Links with a port number are not accepted. " + HINT);
  if (host !== "github.com") return fail("Only github.com repositories can be scanned. " + HINT);
  if (slash === -1) return fail(HINT);

  let pathPart = rest.slice(slash + 1);
  if (pathPart.endsWith("/")) pathPart = pathPart.slice(0, -1);
  const segs = pathPart.split("/");
  if (segs.length < 2) return fail("The link needs both an owner and a repository name. " + HINT);

  const owner = segs[0];
  let repo = segs[1];
  const tail = segs.slice(2);
  if (tail.length > 0) {
    // Only /tree/<branch...> is tolerated after owner/repo.
    if (tail[0] !== "tree" || tail.length < 2) return fail("Link to the repository itself, not a file or page inside it. " + HINT);
    const branch = tail.slice(1).join("/");
    if (!BRANCH_RE.test(branch) || tail.slice(1).some((p) => p === "" || p === "." || p === "..")) {
      return fail("That branch name looks invalid. " + HINT);
    }
  }
  if (repo.toLowerCase().endsWith(".git")) repo = repo.slice(0, -4);

  if (!OWNER_RE.test(owner)) return fail("That GitHub owner name is not valid. " + HINT);
  if (!REPO_RE.test(repo) || repo === "." || repo === "..") return fail("That repository name is not valid. " + HINT);

  return {
    ok: true,
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    webUrl: `https://github.com/${owner}/${repo}`,
  };
}
