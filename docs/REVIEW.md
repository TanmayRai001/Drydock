# Independent review

A review of the whole repository after the four parallel build tracks were merged: security of the
engine, API and scripts; integration between the site and the engine; accessibility (WCAG 2.2 AA);
build, quality and performance; and documentation.

Security fixes have regression tests in `tests/review/` unless the table says "manual check". The
redaction test was confirmed to fail on the code before the fix; the timing tests encode the
measurements taken before each fix, which are given in the table.

Severity is judged for a public, hosted deployment of the scanner.

## Security findings

| # | Severity | Where | What was wrong | Fix | Test |
|---|---|---|---|---|---|
| S1 | High | `src/engine/detectors/code/model.ts`, `code/rules/config.ts`, `detectors/code.ts`, `detectors/secrets.ts`, `scan.ts` | Code-rule findings leaked full secrets, breaking D7. A hardcoded JWT or session secret was printed in the finding's evidence and snippet; provider keys on a flagged line (for example an API key on the same line as a SQL sink) appeared in code snippets and flow steps; long lines were cut to 240 characters before redaction, so a key straddling the cut survived in part. | Code findings now redact every snippet line, flow step, title and evidence with the secret detector before truncating. Literals that rules identify as secrets (JWT and session secrets, config-file secrets) are registered and redacted wherever they appear quoted. A final scan-wide pass (`scrubFindings`) re-runs secret detection on every reported string and removes any secret value found anywhere in the scanned files, so a future rule cannot leak one by mistake. | `redaction.test.ts`: builds a temporary git repository holding ~19 fake secrets of every kind (assembled at run time), scans it and asserts that no value, and no 10-character slice of one, appears in the JSON result or the Markdown export. |
| S2 | Medium | `src/engine/detectors/secrets.ts` | The Supabase JWT pattern used `\b` before `eyJ`, so a long run of `eyJ…` text was matched quadratically: about 60 s for one 512 KB file. That blocks the Node event loop, so the 2-minute scan timeout could not fire and every other request stalled. | A lookbehind that rejects matches starting inside a token, making the scan linear. | `dos.test.ts` "512 KB run of JWT-looking prefixes" (<1.5 s), plus a check that a real service_role JWT is still found. |
| S3 | Medium | `src/engine/detectors/secrets.ts` | Pairing an AWS key id with its secret searched the whole line around every key id: quadratic on a long minified line (3.3 s on 305 KB). | The search window is bounded to 2,000 characters either side. | `dos.test.ts` "thousands of AWS key ids on one huge line". |
| S4 | Medium | `code/taint.ts`, `code/analyzer.ts`, `code/model.ts`, `code/rules/config.ts`, `code/rules/web.ts`, `detectors/code.ts`, `scan.ts` | The code detector had superlinear cases that a hostile repository can trigger: string "shapes" that double on every line (35 s for 17 lines), a SQL-keyword regex over unbounded literal text (5 s), and per-sink rescans of the whole function text (4 to 5 s for a file of sinks). Analysis was synchronous with no time budget. | Shapes are capped (4 KB of text, 16 unsafe parts); node text is sliced before regex tests; function-level text tests are memoised; analysis yields between files, honours the abort signal and stops starting new files after a 60 s budget, with a note in the report. | `dos.test.ts` "string shapes that double", "long SQL-keyword literal", "thousands of sinks", "stops starting new files once the time budget is spent". |
| S5 | Medium | `code/model.ts`, `scan.ts` | Findings were unbounded: one generated file produced 10,000 findings, and the result (streamed to the browser and rendered) could reach many megabytes. | At most 25 findings per rule per file, and at most 500 listed per scan. The score and counts still include every finding, and the report says when the list was cut. | `dos.test.ts` "thousands of sinks" and "lists at most 500 findings". |
| S6 | Medium | `src/engine/fetch.ts` | git inherited the host's environment and global config. A credential helper, an `http.extraHeader`, a `GITHUB_TOKEN`-style variable or an `insteadOf` rewrite to ssh on the host would let anyone use the scanner to clone private repositories the host can read. | `credential.helper=`, `http.extraHeader=`, `protocol.allow=never` with only https allowed, `core.hooksPath` pointed at the null device, `GIT_CONFIG_GLOBAL` set to the null device, and an allow-listed environment (PATH, HOME, temp dirs, proxies, CA bundles). | `safety.test.ts` "passes flags that disable credential helpers…" and "ignores the global git config… and drops secrets from the environment" (runs real git against a temporary global config with an `insteadOf` rule). |
| S7 | Low | `src/components/scan/markdown.ts` | The Markdown export wrapped repository-controlled text (file names, code, commit subjects) in single backticks, so a file name containing a backtick could break out and inject links or images into a pasted report. | `inlineCode()` uses a fence longer than any backtick run in the text. | `safety.test.ts` "Markdown export keeps repository-controlled text inside code spans". |
| S8 | Low | `scripts/scan.ts` | The CLI printed file names, code and commit subjects raw, so terminal escape sequences in a scanned repository could recolour or retitle the terminal, or write to the clipboard on some terminals. | Control characters are replaced before printing. | Manual check; the function is a one-line replace. |
| S9 | Low | `src/engine/scan.ts` | Detector error notes could include the absolute temporary path of the clone. | Absolute paths are stripped from notes. | Manual check. |
| S10 | Low | `src/app/api/scan/route.ts`, `src/server/scan/protocol.ts` | The per-client rate limit is keyed on `X-Forwarded-For`, which a client can forge when no proxy replaces it, so the limit could be bypassed. | A global cap of 60 scans per 10 minutes on top of the per-client limit. | `safety.test.ts` "API hardening" (status codes and headers); the cap itself is a single limiter call. |
| S11 | Low | `src/components/scan/lib.ts`, `Report.tsx` | The commit link was built from any target that started with the GitHub prefix and any sha string. Not exploitable today (targets are validated server-side), but the link is built from stored or streamed data. | The link requires a canonical repository URL and a 7 to 40 character hex sha. | `safety.test.ts` "builds a commit link only from a canonical GitHub URL and a hex sha". |
| S12 | Low | `scripts/bench-code.ts` | The benchmark walker used `statSync`, which follows symlinks out of the scanned folder. | `lstatSync`; symlinks are skipped. | Manual check. |
| S13 | Low | `next.config.ts` | No app-wide security headers. | Content-Security-Policy (`default-src 'self'`, no framing, `object-src 'none'`), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`; `poweredByHeader: false`. Scripts still need `'unsafe-inline'` because the App Router inlines its bootstrap scripts and nonces would force every page to render dynamically. Verified in the browser: no CSP violations on any page. | `safety.test.ts` "app-wide security headers…". |
| S14 | Low (maintainability) | `src/engine/github-url.ts`, `src/server/scan/target.ts`, `validate-target.ts`, `fetch.ts` | Two GitHub URL parsers with different rules: the form accepted URLs the engine then rejected (trailing-hyphen owners) and rejected ones it accepted (`.github` repositories). | One pure parser in `src/engine/github-url.ts`, used by the engine, the API and the form. | `safety.test.ts` "one GitHub URL parser…" (normal forms, bypass attempts, names starting with `-`). |

## Integration and honesty fixes

- **Hero mock** (`AppFrame.tsx`): the numbers now follow the real scoring. 1 critical (25), 2 high (12 + 12),
  2 medium of the same rule (5 + 2), 1 low (2) = 58 points, score 42, grade D. The fix-first list,
  severities, rule wording ("traced inside one function") and redaction style match the engine.
- **Rule cards** (`RuleFamilies.tsx`): removed an `auth.route` rule that does not exist and corrected rule ids
  and severities to the catalog (for example `inject.sql` is high, `xss.dangerous-html` is medium). The
  client-exposed example now uses a variable name the engine actually flags.
- **Claims removed:** "missing auth checks" / "API routes without an auth or ownership check" on the scan page and
  in the clean-report text. No such rule exists; the text now names JWT, session and password-hash checks.
- **Local mode:** the landing terminal mock showed `npm run dev` scanning a folder, which does not happen. It now
  shows `npm run scan -- ~/code/my-app`. The web form now also accepts an absolute folder path and sends it to
  the server, which allows it only with `SHIPCHECK_ALLOW_LOCAL=1`. Paths are never read from the address bar,
  so a link cannot start a local scan.
- **Benchmark:** links pointed at `/docs/benchmark` (404) and `/#benchmark`. There is now a real `/benchmark`
  page with the numbers from `docs/BENCHMARK.md`, and every link points at it.
- `layout.tsx` sets `data-scroll-behavior="smooth"` (so route changes jump to the top instantly instead of smooth-scrolling, the Next 16 opt-in); `next.config.ts`
  sets `devIndicators: false`.
- The GitHub repository link is one placeholder constant, `GITHUB_URL` in `src/components/site/links.ts`.
  It still points at `https://github.com/` and must be set before launch.
- Verified patches, Fix PR and AI explanations appear only under "Next".

## Accessibility (WCAG 2.2 AA)

Checked with axe-core (WCAG 2.0/2.1/2.2 A and AA plus best practices) in Chromium at 1440, 390 and 320 px,
plus scripted checks: keyboard walkthrough with focus-ring detection, every scan state (empty, validation
error, scanning, error, results, expanded finding, filtered), live-region text, computed text contrast
with alpha compositing, target sizes, reduced motion and 200% zoom (640 CSS px).

Fixed:

| Severity | Where | Issue | Fix |
|---|---|---|---|
| Serious | `src/components/scan/scan.module.css` | On phones the URL field collapsed to 20 px tall (`flex: 1` in a column sets the height basis to 0), below the 24 px minimum target and hard to tap. | `flex: none` in the column layout; the field is 48 px. |
| Serious | `src/components/scan/ScanApp.tsx` | Submitting the form unmounted it, so keyboard focus fell back to `<body>` while the scan ran. | The scanning heading takes focus when focus would otherwise be lost. |
| Moderate | `ScanApp.tsx` | `aria-label` on a plain `<span>` (elapsed time) is prohibited and ignored by some screen readers. | Visually hidden text instead. |
| Moderate | `src/app/benchmark/page.tsx` | Scrollable table regions shared accessible names with their sections (`landmark-unique`). | Distinct labels. |

Checked and fine: skip link first in tab order; every focusable element shows a visible focus ring; focus
order follows reading order; one `h1` per view and no skipped heading levels; landmarks; form label,
`aria-invalid` and `aria-describedby` on errors, with focus returned to the field; `aria-expanded` /
`aria-controls` on findings and `aria-pressed` on filters, all operable with Enter and Space; a polite live
region announces scan stages, completion and the filtered count; error headings take focus; no text below
4.5:1 (3:1 for large text) on any page, except disabled filter chips, which WCAG exempts; all controls are at
least 44 px except inline text links, which are exempt; with reduced motion no animation runs and no content
stays hidden; no horizontal scrolling at 320 px or at 200% zoom; no console errors or CSP violations.

## Build, quality and performance

- `npm run build`, `npx tsc --noEmit`, `npx eslint` and `npm test` (176 tests) are clean.
- Production smoke test with `next start`: `/`, `/scan`, `/scan?example=nodegoat` and `/benchmark` return 200;
  a real `POST /api/scan` of OWASP NodeGoat streams progress and returns score 4, grade F, 9 findings
  (the same as before the review); invalid targets return 400 without internals.
- The engine is not in client bundles: no `child_process`, `@babel/parser`, git arguments or secret patterns
  in `.next/static`. Only the rule text and types are shared with the browser.
- Detection did not change: the code rules were run before and after the review on NodeGoat, DVNA, Juice Shop and
  node-express-realworld-example-app with identical finding ids, severities and confidence. Only redaction of
  evidence and snippets differs.

## Checked and found fine

- The API route caps the body at 2 KB, requires JSON, rejects `Sec-Fetch-Site: cross-site`, validates the
  target before taking a scanner slot, releases the slot in `finally`, aborts the scan when the client
  disconnects, and maps every error to a fixed message (`classifyError` never forwards raw messages).
- Responses carry `Cache-Control: no-store` and `nosniff`.
- `git clone` passes the URL after `--`; `--single-branch --no-tags --depth N`; a size watchdog and process-group
  kill on timeout; the temporary folder is always removed.
- File collection uses `lstat` and `O_NOFOLLOW`, skips symlinks, and caps files, bytes and directory entries.
- History scanning uses `--no-ext-diff --no-textconv`, so repository attributes cannot run a diff driver.
- The browser never renders repository text as HTML: React escapes it and there is no `dangerouslySetInnerHTML`
  in the app (it appears only as text in a rule card).
- The stored NodeGoat example matches what the current engine produces (score 4, grade F, 9 findings).

## Not fixed, and why

- **Very deeply nested expressions** (tens of thousands of levels) overflow the parser's stack; the error is
  caught and that one file's code findings are skipped with a note. Acceptable for a scanner.
- **`SHIPCHECK_ALLOW_LOCAL`** lets any client read any folder the server can read. It is a local-only switch by
  design and is documented as never-for-production.
- **CSP needs `'unsafe-inline'` for scripts** (see S13). Moving to nonces would make every page dynamic.
- **The per-client limit still trusts `X-Forwarded-For`** when no proxy rewrites it; set
  `SHIPCHECK_PROXY_HOPS` on deployment. The global cap bounds the damage either way.
- **The GitHub link placeholder** (`GITHUB_URL`) needs the real repository URL before launch.

---

# Round 2

A second independent review after the fix features landed: the patch engine (`src/engine/fix/`), the
optional AI layer (`src/engine/llm/`, `/api/fix`, `/api/ai-status`), Fix PR (`src/server/github/`,
`/api/fix-pr`), the fix UI (`src/components/fix/`), the demo repository and examples, and the
Dockerfile. Regression tests are in `tests/review2/` unless the table says otherwise. Severity is
judged for a public, hosted deployment.

## Security and correctness findings

| # | Severity | Where | What was wrong | Fix | Test |
|---|---|---|---|---|---|
| R1 | High | `src/server/github/fix-pr.ts`, `validate.ts`, `markdown.ts`; new `src/engine/fix/recheck.ts` | Fix PR trusted the browser. Validation only checked that `verification.verified === true` and that the flags agreed, so any client could send arbitrary `after` code (a backdoor, a still-injectable query) marked as verified, and the pull request body then said Shipcheck had verified it. AI patches were also only ever checked on a code region, never on the whole file. | The server re-runs its rules on every patched file at the base commit before writing anything: the original must report the claimed rule inside the patch's lines, the patched file must parse, the rule must no longer fire in the replaced lines, and no rule may report more issues than before (minus those fixed). Files Shipcheck doesn't analyse are refused. Failure is a 409 and nothing is created; there is a 20 s budget, and the loop yields to the event loop. `ruleId` is now required and must be a known rule; `secret.*` patches and duplicate finding ids are refused. The PR body no longer shows client-supplied verification text and says the re-check happened at the base commit. | `fix-pr-recheck.test.ts` (7 tests: good patch opens a PR; injection left in, a new `eval`, a "fix" where no finding exists, a wrong rule id and a README patch are each a 409 with no writes; missing, unknown or secret rule ids and duplicate finding ids are a 400). `tests/github/*` updated. |
| R2 | Medium | `src/engine/fix/templates/web.ts` | The open-redirect template's allow-list regex (`^\/(?!\/)`) accepted `/\evil.com`-style backslashes only partly and accepted tabs, newlines and other control characters: browsers strip those from URLs, so `/<TAB>/evil.com` becomes `//evil.com`, an off-site redirect, on frameworks that don't percent-encode the `Location` header. A non-string target (an array from `?next=a&next=b`) was also passed through. | The regex is now `^\/(?![\/\\])[^\x00-\x20\x7f]*$` and the value is always `String(...)`'d before the test and the redirect. `/%2F%2Fevil.com` stays allowed: it is a same-host path to a browser. | `templates.test.ts`: a bypass list (`//`, `/\`, tab, newline, CRLF, space, NUL and others) is rejected, `/%2F%2Fevil.com` resolves to the same host, the regex is linear. |
| R3 | Medium | `src/engine/fix/templates/web.ts` | The unsafe-HTML template imported plain `dompurify` in server-rendered frameworks (Next.js, Remix, Gatsby, Astro, Nuxt, SvelteKit). DOMPurify 3 has no `sanitize` function without a DOM, so the "verified" patch threw during server rendering of the demo app. | SSR projects get `isomorphic-dompurify`; client-only projects keep `dompurify`. Examples regenerated. | `templates.test.ts` "a Next.js project gets isomorphic-dompurify". |
| R4 | Low | `src/app/api/ai-status/route.ts` (handler moved to `src/server/fix/ai-status.ts`) | With Cache Components, `/api/ai-status` was prerendered at build time (it read request headers only when Ollama was enabled), so the UI showed the build machine's AI settings: Ollama could never be offered after enabling it at run time, and `SHIPCHECK_ALLOW_BYO_KEY=0` still showed the key option (the server still refused those requests). Found from the `next build` route table (`○ /api/ai-status`). | `await connection()` first, like `/api/health`. The build now lists it as dynamic, and a production server reported `enabled: true` with `SHIPCHECK_ENABLE_OLLAMA=1` set at start. | `routes-dynamic.test.ts`: every API `GET` handler awaits `connection()` first. |
| R5 | Low | `src/engine/fix/index.ts`, `src/engine/llm/index.ts` | An AI patch could be built from a context region that contained a redacted secret (`sk_l••••`). The patch would write the bullet marks into the file and could never apply to the real file. | No patch when the region or the replacement contains redaction marks or a secret; `/api/fix` says why ("rotate the key and use the fix prompt instead"). | `patch-leaks.test.ts` (3 tests, including a fixture with 10 fake secrets in template literals, concatenations, objects, comments, a long line and next to every patched sink: no secret or redaction mark appears in any patch, JSON or Markdown). |
| R6 | Low | `src/components/fix/FixSection.tsx`, `FixSummary.tsx`, `docs/AI.md` | AI patches were described as "applied to a copy of the file", but `/api/fix` only has the finding's code region. | The badge and summary say AI patches were re-checked on the captured code region; docs/AI.md explains exactly what "verified" means for AI patches and that Fix PR re-checks the whole file. | Manual check in the browser. |
| R7 | Low (performance) | `src/engine/fix/index.ts`, `verify.ts` | Each patch re-analysed the unpatched file again. On 20 hostile 270 KB files the fix stage hit its 20 s budget. | The original file's findings are cached per file in a fix session. Measured: about 15 s, event-loop lag under 1 s. | `dos.test.ts` (6 large hostile files finish in under 15 s with event-loop lag under 3 s; a spent budget gives no patches, a note, and still every fix prompt). |

## Anthropic provider on the official SDK

`src/engine/llm/providers/anthropic.ts` now uses `@anthropic-ai/sdk` (the one new dependency) instead
of raw HTTPS:

- a client per request with the user's key; the model id is always the user's setting (no default);
- `baseURL` fixed to `https://api.anthropic.com` (the SDK would otherwise read `ANTHROPIC_BASE_URL`
  from the server's environment), the key passed explicitly (so `ANTHROPIC_API_KEY`, auth tokens and
  credential profiles on the server are never read), `logLevel: "off"` (so `ANTHROPIC_LOG=debug` can't
  log requests) and OpenTelemetry off;
- `maxRetries: 1`, the SDK timeout set to the existing budget, and an outer abort controller that ends
  the whole call (retries included) at `SHIPCHECK_AI_TIMEOUT_MS` and passes the caller's signal through;
- a `fetch` wrapper that refuses redirects and cuts replies off at 512 KB;
- typed error classes (`AuthenticationError`, `PermissionDeniedError`, `NotFoundError`,
  `RateLimitError`, `BadRequestError`, `UnprocessableEntityError`, `InternalServerError`,
  `APIConnectionTimeoutError`, `APIConnectionError`, `APIUserAbortError`) mapped to our codes and
  messages. The SDK's own `message` (which quotes the response body) is never forwarded; only
  `apiMessage`, scrubbed of the key and cut to one line of 180 characters;
- no `temperature`, `top_p` or `top_k`; `stop_reason === "refusal"` is a `provider_error`; text is read
  by narrowing on `block.type === "text"`. The SDK manages the version header.

Tests (`tests/llm/providers.test.ts`, 12 for this provider) mock `fetch`: request shape and headers,
environment variables ignored, refusal, no text, 401/403 (key scrubbed from message, stack and JSON,
no retry), 404, 400, 429/500/529 (exactly one retry), network failure, redirect refused, size cap,
overall timeout, and caller abort. A real call with a fake key through a production build returned
"Anthropic rejected the API key" with nothing logged.

## Checked and found fine

- **SSRF (OpenAI-compatible base URL).** `ssrf.test.ts` (21 tests) found no bypass:
  `0.0.0.0`, `0`, `[::]`, IPv4-mapped and NAT64/6to4/Teredo forms, uppercase, full-width and circled
  `localhost`, full-width digits, the ideographic full stop, tabs, `%2f@`, `\@`, trailing dots and
  internal suffixes are rejected at validation or at connect time. DNS rebinding (a public answer, then a
  private one) is blocked because every connection resolves through the guarded lookup, empty answers
  are refused, and a 307 to `169.254.169.254` is not followed. Wildcard-DNS names (nip.io) and
  punycode pass validation by design and are then blocked by the address check.
- **Key handling.** Keys are not in any error message, stack, log line or response, in every error
  path tested (provider errors that echo the key, network errors, malformed replies). The browser keeps
  AI settings in `sessionStorage` without the key, and the GitHub token is cleared after sending
  (checked in the browser).
- **Prompt injection.** Repository text is fenced with a per-request random marker, and the reply is
  parsed strictly; a successful injection can at most produce a bad explanation (rendered as text) or a
  patch that verification drops. A client-supplied finding is rebuilt field by field, and its patch is
  ignored.
- **Patch engine.** Secret findings never get a patch. The path-traversal template resolves and
  checks `startsWith(base + sep)`, so `/base-evil` and absolute paths are rejected (symlinks inside the
  base are outside what a static patch can prove; the summary does not claim otherwise). SQL patches
  leave no interpolation for template, concatenation and `LIKE` shapes. The HTML-escape helper escapes
  both quote characters.
- **Fix PR.** Paths, Markdown and mentions in the PR body, the commit message and the title are
  escaped; the branch is created last and deleted if the PR can't be opened; GitHub's host is pinned;
  the client only links to `https://github.com/<owner>/<repo>/pull/<n>`.
- **UI.** No `dangerouslySetInnerHTML` with untrusted text; the AI explanation is rendered as text. No CSP
  violations or console errors on any flow below.
- **Accessibility.** axe-core (WCAG 2.0/2.1/2.2 A and AA plus best practice) reports 0 violations at
  1440 and 390 px on `/`, `/scan`, `/scan?example=demo` (with a patch expanded, the split/unified
  toggle used, the verification disclosure opened, and the AI settings open), `/benchmark`, and a
  mocked live scan with the Fix PR dialog open and after a mocked PR was opened. Keyboard: every tab stop
  shows a focus ring, Escape closes the dialogs and returns focus to the opener, and focus stays inside
  the PR dialog. No horizontal scrolling at 320 px on any page, with every finding expanded.
- **Patches apply.** Every patch in the regenerated demo report, and the combined download (6 patches;
  one overlapping patch is left out and the UI says so), passed `git apply --check` on a fresh copy of the
  demo repository.
- **Build.** `npm test` (514 tests), `npx tsc --noEmit`, `npx eslint .` and `npm run build` are clean.
  `next start` served every page; a real `POST /api/scan` of OWASP NodeGoat returned 9 findings with 5
  verified patches. The engine, the SDK and the GitHub client are not in `.next/static` (the only
  `child_process` text there is inside the stored demo report's diff).
- **Container.** The Dockerfile now builds standalone output (`SHIPCHECK_STANDALONE=1`): the image
  dropped from about 1 GB to about 420 MB, runs as `node` with a read-only `/app`, and holds no
  secrets. `/api/health` reports only `{status, git}`. A copy of `.next/standalone` in an unrelated
  folder ran a real NodeGoat scan and an Anthropic call.

## Not fixed, and why

- **AI patches from `/api/fix` are verified on a region only.** The server doesn't have the file. This
  is now stated in the UI and docs, and Fix PR re-checks the whole file.
- **The Fix PR re-check is per file.** An issue that spans files is outside what it can prove; it is
  documented in docs/FIX-PR.md.
- **Files with more than 25 findings of one rule can't get a verified patch** for that rule, because
  the per-file cap means the re-scan can reveal a 26th finding that looks new. Conservative, so left.
- **Two patches in the same file starting on the same line get the same download file name** (for
  example `export.ts-1`); the browser renames the second. Cosmetic.
- **`ANTHROPIC_CUSTOM_HEADERS`** in the server's environment is still added by the SDK. It is the
  operator's own setting, and it is documented in docs/AI.md.

---

# Round 3

A third independent review of the engine (`src/engine/`), the server modules (`src/server/`) and
the API routes (`src/app/api/`), looking at them as an attacker who controls the scanned
repository, the request body, an AI provider's reply or a GitHub response. Every fix has a
regression test in `tests/review3/`; each test was run against the code before its fix and
failed (the timing tests time out or exceed their limit, the others fail their assertions), except
T5, whose size function is new; the clone change was checked by hand on real repositories.
Timings were measured on the review machine. Severity is judged for a public, hosted deployment.

## Security and correctness findings

| # | Severity | Where | What was wrong | Fix | Test |
|---|---|---|---|---|---|
| T1 | High | `src/engine/detectors/secrets.ts` (Twilio auth token pattern) | `twilio\w*?(auth\|token\|secret)\w*…` nests a lazy and a greedy unbounded run over the same characters. One long word such as `twilioauthtwilioauth…` makes it cubic: 8 KB took 0.6 s, 16 KB about 5 s, 64 KB several minutes. A repository needs one such file (in the tree or in any of the last 20 commits) to block the Node event loop for the whole scan, so the API's scan timeout can't fire and every other request stalls. | Both runs bounded to 40 characters. Linear: 512 KB of either shape now takes a few milliseconds, and names such as `MY_TWILIO_AUTH_TOKEN` are still found. | `dos.test.ts` "the Twilio auth token pattern is linear" (3 tests, including detection). |
| T2 | High | `src/engine/fix/templates/web.ts` (`xss.reflected` template) | To reuse an existing escape helper, the template ran `import[^;]*\bescape\b[^;]*from` (and three other names) over the whole file. Without a semicolon in reach this backtracks cubically: a 22 KB file of `// import escape …` comment lines took 5.7 s, and the per-patch time limit is only checked afterwards. It also matched names inside comments and strings. | The helper is looked up in the module's top-level declarations (imports, `require` destructuring, functions, variables) from the AST that is already parsed. | `dos.test.ts` "fix templates …" (cubic input under 1.5 s; reuses an imported, required or declared helper; ignores a name inside a string). |
| T3 | High | `src/engine/fix/templates/web.ts` (`xss.dangerous-html` template) | `/^\s*["']use client["']/m` over the whole file is quadratic on blank lines (`\s` matches newlines): 60,000 newlines took 1.7 s, a 290 KB file about 40 s. | Read the `"use client"` directive from the AST. | `dos.test.ts` (290,000 newlines under 3 s; a `"use client"` file still gets `dompurify`, a server file `isomorphic-dompurify`). |
| T4 | High | `src/engine/detectors/history.ts` | The history hunt redacted each finding against every value in its diff block, and checked every old fingerprint against every current file in memory: quadratic in the number of deleted keys. A commit that adds and then deletes one 170 KB file of 8,000 AWS key ids made a scan take 136 s with the event loop blocked throughout (2,000 keys: 9 s). | At most 25 history findings per file per commit (the code rules' cap), and the in-memory "still present?" check only runs while fingerprints × bytes stays under 2·10^8; past that `git grep -F -f -` (one pass for all patterns) decides. | `dos.test.ts` "the history hunt is not quadratic…" (8,000 keys: under 10 s, event-loop lag under 3 s, 25 findings, no key in the output). Measured after: about 1 s. |
| T5 | Medium | `src/engine/fetch.ts` | The size watchdog polls the clone folder every 1.5 s, but git objects are compressed: one small blob of zeros, or one blob listed under thousands of paths, expands to gigabytes during checkout, far faster than the poll. A pack of a few MB could fill the server's temp disk (or memory, if `/tmp` is tmpfs) before the clone was stopped. | Clone with `--no-checkout`, read `git ls-tree -r -l -z HEAD`, refuse when pack plus work-tree size exceeds the cap or the tree has more than 200,000 files, then `git checkout`. The watchdog and the clone deadline still cover every step. | `safety.test.ts` "the clone's work tree is sized before checkout" (sums real `ls-tree` output, ignores submodules, an 8 GB tree is caught, unparseable output fails closed). Manual check: NodeGoat, DVNA, Juice Shop, Express, Got, Koa, Fastify and the RealWorld app clone and scan exactly as before. |
| T6 | Medium | `src/server/scan/client-key.ts` (all three POST APIs) | With `SHIPCHECK_PROXY_HOPS=N`, the key is the N-th address from the right of `X-Forwarded-For`, but the list was cut to its first 20 entries *before* counting from the right. A client that sent 21 or more forged addresses moved the proxy-appended one out of the window and chose its own key, bypassing the per-client limits of `/api/scan`, `/api/fix` and `/api/fix-pr` (only the global caps remained). Also, with proxies configured, a request that did not come through them fell back to a client-supplied `X-Real-IP`. | Count from the right on the whole list (the header size is already bounded by the HTTP server). With hops configured, a missing or invalid entry gives the shared `unknown` bucket instead of trusting `X-Real-IP`. | `safety.test.ts` "rate-limit key behind trusted proxies" (30 forged entries with one and two hops; no `X-Real-IP` fallback; hops 0 unchanged). |
| T7 | Medium | `src/engine/fix/redact.ts` | Captured context (`finding.context.code`) and the fix prompt of a `.env` finding redacted only values whose *names* look sensitive. The snippet masks every value, but the context showed `SMTP_PASS=…`, `MAIL_PASS=…` or `ADMIN_PIN=…` in full, and that text goes to the browser, the Markdown export and any AI provider. Breaks D7. | For env files the redactor masks every assignment value, the same way their snippets do. | `safety.test.ts` ".env values never reach context or the fix prompt". |
| T8 | Low | `src/engine/fix/index.ts` | A template patch's region is capped at 200 lines but not in bytes. With a few long lines a single 300 KB file produced about 1 MB of JSON per patch (`before`, `after` and `diff` each carry the region), so a hostile repository could inflate a streamed result to hundreds of MB. Such patches could not be opened as a pull request anyway (Fix PR refuses patch text over 20 KB). | No template patch whose `before` or `after` is over 20 KB (`MAX_PATCH_TEXT_BYTES`, asserted equal to Fix PR's limit). The finding keeps its context and fix prompt. | `dos.test.ts` "patch size is bounded". |
| T9 | Low | `src/engine/detectors/history.ts` | Git's C-quoted paths (`"conf\nprod.env"`) were unquoted only for `\"`, `\\` and `\t`, in two passes (so `\\t` became a tab). A tracked `.env` whose name has a newline was then not found in `git ls-files` and was reported a second time as "deleted but still in history". | One-pass unquoting of every C escape, octal bytes as UTF-8. | `safety.test.ts` "history paths with C-quoted names". |
| T10 | Low (precision) | `src/engine/detectors/code/rules/web.ts` | `path.traversal` flagged `res.download(req.params.file, { root })`, the safe idiom from Express's own `examples/downloads` (with `root`, Express resolves under it and refuses `..`). Only `sendFile` was exempt. | The `root` exemption applies to both. | `precision.test.ts`. |
| T11 | Low (precision) | `src/engine/detectors/code/rules/web.ts` | `xss.reflected` flagged object and array literals with a tainted field, e.g. `reply.send({ data: \`${id}\` })` in Fastify's integration server (three findings in app code). Express, Fastify and Koa send these as JSON. | Object and array literals are not HTML sinks. | `precision.test.ts`. |

## False-positive hunt on real repositories

Scanned with `npm run scan` after the fixes: OWASP NodeGoat (score 4 F, 9 findings, 5 patches),
DVNA (27 F, 6 findings, 5 patches) and Juice Shop (0 F, 66 findings, 28 patches) give exactly the
same findings as before, so the numbers in docs/BENCHMARK.md are unchanged (none of its repositories
uses `res.download` with `root` or sends object literals with `send`). On clean projects: Koa has
no findings; Express has only test and example code (not scored, now one finding fewer after T10);
Got has three findings, all in test code; the RealWorld example's two findings are true positives;
Fastify's three app-code findings were the T11 false positives.

## Checked and found fine

- **Clone and walk.** Symlinks become plain files (`core.symlinks=false`) and are skipped again by
  `lstat`; git refuses `.git` paths in trees; FIFOs and devices are skipped by `isFile()` (git can't
  create them in a checkout); hooks, filters (no config can define a driver: global and system
  config are off), LFS smudge and submodules are disabled; file names with newlines or control
  characters are carried as data (`-z` everywhere). The clone and every later git call run under one
  deadline and are killed as a process group on abort; the temp folder is removed on every path.
- **Detector fuzzing.** Every code rule's trigger combined with nine padding shapes (290,000 blank
  lines, 14,000 imports, long comments, nested braces, quote chains, repeated directives…) on both
  sides: analysis plus patching stayed under 0.7 s per file. 400 repeated-token inputs of 200 KB
  built from the secret patterns' own fragments: worst 0.24 s.
- **SSRF.** Round 2's guard still holds; nothing in the provider path changed. **Keys and tokens**
  are not in any error, log line or response path read in this round.
- **Fix PR.** A patch can only touch a file where the server's own re-check finds the claimed rule
  inside the patched lines at the base commit; `before`/`after` are capped at 20 KB; paths are
  validated and GitHub's host is pinned.
- **Score and ids.** Per-rule caps, test-code exclusion and pick-top ordering behave as documented;
  ids are hashes of rule, file, line and position, and duplicates are dropped before scoring.

## Not fixed, and why

- **Fastify `reply.send(string)` is plain text, not HTML**, so `xss.reflected` over-reports in Fastify
  apps (eight findings in Fastify's own tests, which are not scored). Telling Fastify from Express
  needs framework detection (`fastify()` instances, or the `reply` parameter of a Fastify route);
  the test case and the reasoning are noted here for the next rules pass.
- **`/api/ai-status` returns the operator's Ollama URL** when Ollama is enabled. It is the operator's
  own setting, shown so the UI can say where the model runs; on a public deployment Ollama should be
  off (docs/DEPLOY.md).
- **A FIFO swapped in between `lstat` and `open`** (local mode only: a clone can't contain one) would
  block that read. Opening with `O_NONBLOCK` would close it; it isn't reachable from the hosted API.
- **The OpenAI-compatible provider can POST to any public HTTPS host** the user names, with the user's
  key. That is the feature; operators can restrict it with `SHIPCHECK_AI_HOSTS`, and requests are
  rate limited.
