/**
 * The copy-ready fix prompt: something a user pastes into their own AI coding tool. Short,
 * specific (file, line, what is wrong), with the constraint that matters for this rule, and
 * never a secret value.
 */
import { RULES } from "../rules/catalog";
import type { Finding } from "../types";

export const ROTATE_FIRST = "Rotate/revoke this key first — removing it from code does not un-leak it.";

/** What to do, phrased as instructions to a coding assistant. */
const ASK: Record<string, string> = {
  "inject.sql":
    "Rewrite the query as a parameterised query: put placeholders in the SQL text and pass the values separately in the form this database library expects. Remove any quotes that were wrapped around the inserted values.",
  "inject.nosql":
    "Stop request data from becoming part of the query structure: pick the exact fields you expect and force their type (String()/Number()), and replace any $where string with normal query operators.",
  "inject.command":
    "Run the program with execFile/spawn and a fixed program name, passing user values as separate array arguments, with no shell. Validate the value against a strict pattern if it is passed to a tool that reads options.",
  "inject.code":
    "Remove the eval-style call. If the value is a number, parse it with Number()/parseInt(x, 10) and reject NaN; if it is data, use JSON.parse; otherwise use a safe parser for the format.",
  "xss.dangerous-html":
    "Render the value as text if it doesn't need to be HTML. If it must be HTML, sanitise it with DOMPurify.sanitize() before it is rendered.",
  "xss.reflected":
    "HTML-escape every user-controlled value before it goes into the response, or return the data as JSON with res.json() instead of building HTML.",
  "redirect.open":
    "Only redirect to same-site paths: accept the target only if it starts with a single \"/\" (not \"//\" or \"/\\\"), otherwise redirect to \"/\". Keep any existing allow-list of external URLs, but compare whole origins rather than prefixes.",
  "path.traversal":
    "Reduce the user value to a plain file name with path.basename(), resolve the full path against the intended folder, and refuse the request if the resolved path does not start with that folder.",
  "auth.jwt":
    "Read the signing secret or key from an environment variable with no fallback, fail at startup if it is missing, and always use jwt.verify with an explicit algorithms list (never \"none\", never jwt.decode to trust a token).",
  "config.cors":
    "Replace the open CORS setting with an explicit list of allowed origins, read from an environment variable (for example CORS_ORIGINS, comma-separated).",
  "crypto.weak-password-hash":
    "Hash passwords with bcrypt or argon2 and check them with the library's compare/verify function. Plan how existing MD5/SHA1 hashes get migrated (for example re-hash on next successful login).",
  "config.insecure-session":
    "Read the session secret from an environment variable with no fallback and fail at startup if it is missing; keep httpOnly on and set secure in production.",
  "secret.hardcoded":
    "Replace the hardcoded value with an environment variable read on the server (process.env.NAME), and make sure the value is not committed anywhere else.",
  "secret.env-committed":
    "Remove the file from git with `git rm --cached`, add .env and .env.* to .gitignore, and keep a committed .env.example with placeholder values only.",
  "secret.client-exposed":
    "Rename the variable without the public prefix, use it only in server code (an API route, server action or backend), and have the browser call that server code instead.",
  "secret.history":
    "No code change is needed for the current files. Rotating the key is the fix; optionally purge it from history with git filter-repo afterwards.",
};

const CONSTRAINT: Record<string, string> = {
  "crypto.weak-password-hash": "Keep behaviour the same for users; adding bcrypt or argon2 as a dependency is expected here.",
  "xss.dangerous-html": "Keep the rendered output the same for normal content; adding DOMPurify as a dependency is fine if the project doesn't have a sanitiser yet.",
};

/** Steps the developer must take outside the code for secret findings (also used as patch follow-ups). */
export function secretSteps(f: Finding): string[] {
  const steps = [ROTATE_FIRST];
  if (f.ruleId === "secret.history") steps.push("Optionally purge it from git history with git filter-repo, and ask collaborators to re-clone.");
  else if (f.ruleId === "secret.env-committed") steps.push("Remove the file from the repository (git rm --cached), add it to .gitignore and set the values in your host's environment settings.");
  else steps.push("After rotating, optionally purge the old value from git history with git filter-repo.");
  return steps;
}

function oneLine(s: string, max = 200): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** The fix prompt for one finding. `redact` is applied to every repository-derived string. */
export function buildFixPrompt(f: Finding, redact: (s: string) => string = (s) => s): string {
  const rule = RULES[f.ruleId];
  const where = f.commit ? `${f.file} (in commit ${f.commit.sha.slice(0, 7)}, line ${f.line})` : `${f.file}, line ${f.line}`;
  const lines: string[] = [];
  lines.push(`Fix a security issue in ${where}.`);
  lines.push("");
  lines.push(`Problem: ${oneLine(redact(f.title))}.${rule ? ` ${rule.why}` : ""}`);
  const flow = f.flow?.filter((s) => s.kind !== "pass");
  if (flow && flow.length >= 2) {
    const src = flow[0];
    const sink = flow[flow.length - 1];
    lines.push(`User input \`${oneLine(redact(src.label), 80)}\` (line ${src.line}) reaches \`${oneLine(redact(sink.label), 80)}\` (line ${sink.line}).`);
  }
  if (f.ruleId.startsWith("secret.")) {
    lines.push("");
    lines.push("Before changing code:");
    for (const s of secretSteps(f)) lines.push(`- ${s}`);
  }
  lines.push("");
  lines.push(`What to do: ${ASK[f.ruleId] ?? rule?.fix ?? "Fix the issue described above."}`);
  lines.push(
    `Constraints: keep the existing behaviour for valid input; change as little code as possible; ${CONSTRAINT[f.ruleId] ?? "don't add dependencies unless necessary."} Don't paste any secret values into code, comments or chat.`,
  );
  lines.push("");
  lines.push("When done, verify by re-running Shipcheck on the repository and checking that this finding is gone and no new ones appeared.");
  return lines.join("\n");
}
