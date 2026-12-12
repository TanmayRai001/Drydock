import type { RuleInfo } from "../types";
// Owned by the code-rules work: inject.*, xss.*, auth.*, config.*, crypto.*, redirect.*, path.* rules.
// Severity here is the rule's typical severity; individual findings may be raised or lowered
// (e.g. inject.command is critical when user input is traced into it, high otherwise).
export const CODE_RULES: RuleInfo[] = [
  {
    id: "inject.sql",
    title: "SQL injection",
    severity: "high",
    blastRadius:
      "Someone can type a crafted value into your app and read, change or delete any data in your database, including other users' accounts and passwords.",
    why:
      "The SQL query is assembled by gluing strings together, so whatever the user sends becomes part of the SQL command itself instead of being treated as plain data.",
    fix:
      "Never build SQL with + or template strings. Pass values separately as parameters (e.g. `db.query('SELECT * FROM users WHERE id = $1', [id])`), or use your ORM's query builder or a tagged template like sql`...` / Prisma's $queryRaw`...`, which escape values for you.",
    cwe: "CWE-89",
    family: "Injection",
  },
  {
    id: "inject.nosql",
    title: "NoSQL (MongoDB) injection",
    severity: "high",
    blastRadius:
      "An attacker can log in without a password, read records that belong to other users, or run their own JavaScript inside your database server.",
    why:
      "The database filter is built from request data. A JSON body or query string can contain objects like {\"$ne\": null} instead of a plain string, and $where runs the string you give it as JavaScript inside MongoDB.",
    fix:
      "Pick out the exact fields you expect and force their type (e.g. `String(req.body.email)`), or validate the body with a schema library such as zod before querying. Never put user input inside $where; express the condition with normal query operators instead.",
    cwe: "CWE-943",
    family: "Injection",
  },
  {
    id: "inject.command",
    title: "Shell command injection",
    severity: "critical",
    blastRadius:
      "Anyone who can reach this code can run any command on your server: steal your environment variables and keys, read the database, or install malware.",
    why:
      "The command is run through a shell and contains text that is not fixed in the code. Characters like ; | && or $( ) in that text start new commands.",
    fix:
      "Use execFile or spawn with a fixed program name and pass user values as separate array arguments, without `shell: true`. Better still, avoid the shell entirely and use a Node library for the task. If a value must be used, check it against a strict allow-list first.",
    cwe: "CWE-78",
    family: "Injection",
  },
  {
    id: "inject.code",
    title: "Code injection (eval)",
    severity: "critical",
    blastRadius:
      "An attacker can make your server run their own JavaScript, which gives them the same power as your code: files, secrets, database, and the ability to crash the app.",
    why:
      "eval, new Function, string timers and the vm module turn text into running code. If that text is not fixed in your code, whoever controls it controls your program.",
    fix:
      "Remove eval-style calls. To read numbers use Number() or parseInt(); to read data use JSON.parse(); for formulas use a safe expression parser. Note that Node's vm module is not a security sandbox.",
    cwe: "CWE-95",
    family: "Injection",
  },
  {
    id: "xss.dangerous-html",
    title: "Unsafe HTML rendering (XSS)",
    severity: "medium",
    blastRadius:
      "If the inserted text ever contains a script, it runs in your users' browsers: it can steal their session, act as them, or show fake login forms on your site.",
    why:
      "dangerouslySetInnerHTML, innerHTML and document.write insert raw HTML and skip the automatic escaping that React and the DOM normally apply to text.",
    fix:
      "Render the value as normal text (`{value}` in JSX, `textContent` in the DOM). If you really need HTML, clean it first with DOMPurify.sanitize() or sanitize-html.",
    cwe: "CWE-79",
    family: "Cross-site scripting",
  },
  {
    id: "xss.reflected",
    title: "Reflected XSS",
    severity: "high",
    blastRadius:
      "An attacker can send your users a link that makes your own site run the attacker's script in their browser, letting them steal sessions or act as the victim.",
    why:
      "Text from the request URL or form is written straight into an HTML response. res.send() with a string is served as HTML, so any <script> in that text runs.",
    fix:
      "Return data with res.json() or render it through a template engine that escapes by default. If you must build HTML by hand, escape user values with a library such as escape-html first.",
    cwe: "CWE-79",
    family: "Cross-site scripting",
  },
  {
    id: "redirect.open",
    title: "Open redirect",
    severity: "medium",
    blastRadius:
      "Attackers can send links that start on your trusted domain but forward users to a phishing site, which makes scams look legitimate.",
    why:
      "The redirect destination comes from the request, so anyone can choose where your site sends the user, including other domains.",
    fix:
      "Only redirect to relative paths that start with a single '/' (and not '//'), or check the destination against a list of allowed URLs. Otherwise fall back to a safe default like '/'.",
    cwe: "CWE-601",
    family: "Redirects",
  },
  {
    id: "path.traversal",
    title: "Path traversal",
    severity: "high",
    blastRadius:
      "An attacker can read (or write) files outside the folder you intended, such as your .env file, source code or server configuration, by sending paths like ../../.env.",
    why:
      "A file path is built from request data, and path.join does not stop '../' from climbing out of the folder.",
    fix:
      "Use path.basename() on user-supplied file names, or resolve the full path and check it still starts with your base folder before opening it. For downloads, prefer res.sendFile(name, { root: folder }).",
    cwe: "CWE-22",
    family: "Files",
  },
  {
    id: "auth.jwt",
    title: "Weak JWT handling",
    severity: "high",
    blastRadius:
      "Anyone who knows the secret (it is in your source code) or can send an unsigned token can create login tokens for any user, including admins.",
    why:
      "The JWT secret is written in the code, or the code accepts tokens without a valid signature (the 'none' algorithm or jwt.decode without verify).",
    fix:
      "Load the secret from an environment variable with no fallback value and fail at startup if it is missing. Always use jwt.verify with an explicit algorithms list such as ['HS256'], never jwt.decode, to trust a token.",
    cwe: "CWE-347",
    family: "Authentication",
  },
  {
    id: "config.cors",
    title: "Permissive CORS",
    severity: "high",
    blastRadius:
      "With credentials allowed, any website a logged-in user visits can call your API as that user and read the answers. Without credentials, any site can read your public API responses.",
    why:
      "The CORS settings accept requests from every origin. Combined with credentials (cookies), this lets other sites act on behalf of your users.",
    fix:
      "List the exact origins that may call your API (e.g. `cors({ origin: ['https://myapp.com'], credentials: true })`). Never reflect the request's Origin header back without checking it against that list.",
    cwe: "CWE-942",
    family: "Configuration",
  },
  {
    id: "crypto.weak-password-hash",
    title: "Weak password hashing",
    severity: "medium",
    blastRadius:
      "If your database ever leaks, attackers can recover most users' real passwords within minutes and try them on other sites.",
    why:
      "MD5 and SHA-1 are fast, unsalted hashes. Modern hardware tests billions of guesses per second against them.",
    fix:
      "Hash passwords with bcrypt, scrypt or argon2 (e.g. `await bcrypt.hash(password, 12)`) and compare with the library's verify function.",
    cwe: "CWE-916",
    family: "Cryptography",
  },
  {
    id: "config.insecure-session",
    title: "Insecure session setup",
    severity: "low",
    blastRadius:
      "With the session secret in your code, anyone who sees the repo can forge session cookies and log in as any user. Weak cookie flags make session theft through XSS or plain HTTP easier.",
    why:
      "The session middleware uses a hardcoded secret, or explicitly turns off cookie protections (httpOnly, secure).",
    fix:
      "Read the session secret from an environment variable (no fallback), and leave httpOnly on. Set secure: true in production so the cookie is only sent over HTTPS.",
    cwe: "CWE-798",
    family: "Configuration",
  },
];
