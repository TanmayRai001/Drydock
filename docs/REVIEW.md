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
