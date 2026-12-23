# Decision log

A running record of what was chosen, what was rejected, and why. Read it top to bottom to understand how Drydock was built. Each entry answers the interview question "why did you do it that way?"

---

## D1. TypeScript end to end, scanning JS/TS repos only

- **Chosen:** one language for the UI, API, scanner and tests.
- **Rejected:** a Python scanner with a JS frontend, and supporting several languages in v1.
- **Why:** AI-generated web apps are mostly Next.js, Express, Supabase and Firebase, so JS/TS covers the target users. One language halves the context switching for a solo builder. Depth on one language beats shallow coverage of five.

## D2. Next.js (App Router) for both site and API

- **Chosen:** a single Next.js app. Pages render the landing and results UI, and a Route Handler (`/api/scan`) runs scans on the server.
- **Rejected:** a separate Express backend and a static frontend.
- **Why:** one deploy, one repo, shared TypeScript types between the engine and the UI (`src/engine/types.ts`). The engine itself has no Next.js dependency, so it can move to a worker or CLI later.

## D3. Built-in detectors in pure TypeScript; Semgrep optional later

- **Chosen:** our own detectors. A JavaScript parser (Babel) turns code into a syntax tree, and rules walk that tree. Secrets are found with tight provider-specific patterns plus an entropy check.
- **Rejected (for now):** wrapping Semgrep and gitleaks as the core.
- **Why:**
  1. Semgrep's public rule registry is not reachable from the build sandbox, so we would write our own rules anyway.
  2. A Node-only engine runs on free hosts that cannot install Python or extra binaries. That keeps the $0 budget possible.
  3. Owning the engine is a stronger learning outcome and interview story.
- **Risk:** home-made rules can be noisy. **Mitigation:** precision first, unit tests with tricky negatives for every rule, and a published benchmark against deliberately vulnerable apps.

## D4. Deterministic detection, explanation separate

- **Chosen:** rules decide whether a bug exists. Plain-English text comes from a hand-written catalog (`src/engine/rules/`). An LLM, when added later, will only rewrite explanations and draft patches.
- **Why:** an LLM that "finds" bugs invents some. A security tool that cries wolf loses trust fast.

## D5. Taint tracking inside one function only

- **Chosen:** follow user input (`req.query`, `req.body`, route params…) through variables to a dangerous call, but only within a single function.
- **Rejected:** whole-program data-flow analysis.
- **Why:** cross-file analysis is what commercial tools spend years on. The one-function version is small enough to be correct, and it powers the attack-path view honestly. The UI says "Traced inside one function" so we never overclaim.

## D6. Hostile-input handling for cloned repos

- **Chosen:** clone with hooks disabled, symlinks off, no submodules, no LFS, a timeout and a size cap. Read files without following symlinks, and never run anything from the repo.
- **Why:** a scanner that clones strangers' code is itself an attack surface. Symlinks could point at server files, and git hooks or install scripts could execute code.

## D7. Secrets are redacted inside the engine

- **Chosen:** detectors never put a full secret value into a finding. Only the first few characters survive (`sk_l••••••••`).
- **Why:** results travel over the network, get downloaded as reports and might be shared. Redacting at the source means no later layer can leak them by mistake.

## D8. Git history: report only keys that were "deleted"

- **Chosen:** scan the last 20 commits and report a secret only when it is no longer in the current code.
- **Why:** that's the case developers wrongly believe is safe. Secrets still in the current code are already reported by the normal secret rules, so reporting them twice would be noise. The fix text says to rotate the key, because deleting a file does not un-leak it.

## D9. Explainable score

- **Chosen:** start at 100 and subtract points per rule (critical 25, high 12, medium 5, low 2). Repeats of the same rule cost less (40%), each rule is capped at 2× its weight, and test code is not scored. The UI lists every deduction.
- **Why:** a score without an explanation is a vanity number. Diminishing repeats stop one noisy pattern from zeroing the score.

## D10. Real progress over a streamed response

- **Chosen:** `/api/scan` streams newline-delimited JSON progress events (cloning, reading files, secrets…) and then the result.
- **Rejected:** a fake progress bar, or a job queue with polling.
- **Why:** honest progress with no database and no extra infrastructure ($0).

## D11. Design: dark graphite, one chartreuse accent, sharp radius

- **Chosen:** near-black graphite grounds, a single restrained accent for actions and "verified" marks, severity colours reserved for severity, Geist and Geist Mono, and small corner radii.
- **Rejected:** violet gradients, glassmorphism, glowing blobs (the generic "AI startup" look).
- **Why:** it should read as a precise engineering tool. Reserving colour for meaning (severity, diff, action) makes the results scannable. See `docs/DESIGN.md` for references and details.

## D12. Parallel build with file ownership

- **Chosen:** shared contracts (types, utilities, catalog layout, design tokens) were written first. Then four workstreams built in parallel, each owning its own files, and a fifth review pass followed.
- **Why:** contracts first means parallel work can't drift apart. This is the same principle as agreeing an API schema before front-end and back-end teams split up.

## D13. An independent review pass, with fixes proven by tests

- **Chosen:** after the four builds, a separate reviewer audited security, accessibility and honesty, fixed what it found, and added a regression test for every fix (`tests/review/`). Full list: `docs/REVIEW.md`.
- **What it caught that the builders missed:**
  1. Full secret values leaking through code findings (snippets, evidence), against D7. Fixed by a final scrub pass over every finding. A test now plants about 19 fake secrets and proves none survive into the JSON or Markdown output.
  2. Slow regular expressions and slow rules that a hostile repo could trigger to freeze the server (ReDoS). Fixed with linear patterns, input windows and a time budget.
  3. git inheriting the server's credentials and config, which could have let anyone clone private repos the server can read. Fixed by isolating git's environment.
- **Lesson:** builders test that their feature works; a reviewer tests how it breaks. Security tools need both.

## D14. App-wide security headers

- **Chosen:** a Content-Security-Policy, frame blocking, nosniff, referrer and permissions policies, set in `next.config.ts`.
- **Trade-off:** scripts still need `'unsafe-inline'`. Nonces would force every page to render dynamically and lose static prerendering. That's acceptable for v1 because the app renders no user HTML.

## D15. Patches are shown only when verified, and "verified" has one fixed meaning

- **Chosen:** a fix template or AI draft becomes a patch only if Drydock applies it to a copy of the code and its own rules then agree on three things: the patched code parses, the rule that reported the finding no longer fires in the replaced lines, and no rule reports anything new. Anything else is dropped, and the finding keeps its fix prompt. The check is static: nothing from the repository is installed or run.
- **Rejected:** showing unverified suggestions with a warning label; calling a patch "safe" or "tested"; running the project's tests in a sandbox.
- **Why:** a wrong patch from a security tool does more harm than no patch, because people trust it. A fixed, narrow meaning is something we can prove every time and explain in one tooltip. Running repository code would break D6. The cost is honesty about scope: "verified" doesn't prove behaviour is kept, and for AI patches from `/api/fix` the check covers only the code region captured with the finding (the server doesn't have the rest of the file). The UI and docs/AI.md say so, and Fix PR re-checks the whole file (D18).

## D16. No code patches for leaked secrets

- **Chosen:** secret findings never get a patch, in the scan, from the AI layer, or through Fix PR (the server refuses `secret.*` patches). The report says to rotate the key, and the fix prompt explains how to move it to an environment variable.
- **Rejected:** a template that swaps the literal for `process.env.X`.
- **Why:** removing a key from code doesn't un-leak it: it is still in git history, logs and every clone. A green "verified fix" on a leaked key would tell the user the problem is solved when the only real fix is rotation. Patches near a secret are also withheld if their text would contain redaction marks or the secret itself (D7).

## D17. The AI layer is optional, rule-bound and bring-your-own

- **Chosen:** three modes: none (default), a local model through Ollama that the operator enables, or the user's own Anthropic or OpenAI-compatible key sent for one request. The model only rewrites the explanation and drafts a replacement for the captured region; it can't add, remove or re-rate findings. Repository text sits in randomly fenced data blocks, the reply is parsed defensively, and the patch goes through D15. Anthropic calls use the official SDK, with a client per request, a fixed base URL and our own error messages. OpenAI-compatible calls go through a transport that resolves DNS itself and refuses private, loopback and metadata addresses, with no redirects.
- **Rejected:** a server-side API key paid by the project; letting the model decide true or false positives; an SDK or proxy for arbitrary hosts without SSRF checks.
- **Why:** the $0 budget rules out paying for inference, and a server key on a public site would be abused. Keeping detection deterministic (D4) means the AI can make the output friendlier but never less correct. Scanned code is hostile, so the model's output is treated as untrusted data and must pass the same verifier as a template.

## D18. Fix PR: a per-request token, one commit, branch last, re-checked on the server

- **Chosen:** the user pastes a fine-grained token for one request; it's never stored or logged. Drydock reads the default branch, applies the patches (by line, or by an exact unique match if code moved), **re-runs its rules on every patched file at the base commit**, writes one blob per file, one tree and one commit, and only then creates the branch and opens the pull request. Any mismatch or failed re-check is a 409 and nothing is written.
- **Rejected:** forking; an OAuth app or GitHub App (needs a server secret and hosting); creating the branch first and pushing commits to it; trusting the browser's `verified` flags.
- **Why:** a token in one request keeps the server stateless and free. Creating the branch last means there is never a half-finished branch, and cleanup is needed only if opening the PR fails. The request comes from a browser, so its "verified" flag proves nothing: the round-2 review found a client could send any code marked as verified and get a PR whose body said it was. The server re-check makes the PR text true, and covers AI patches that were checked on a region only. A GitHub App is on the roadmap for when hosting allows it.

## D19. A demo repo and deterministic stored examples

- **Chosen:** `scripts/make-demo-repo.ts` writes a small, fictional notes app with one bug per rule family and a key deleted from `.env` but still in history; `scripts/make-examples.ts` scans it and OWASP NodeGoat and stores the results in `src/data/examples/`. The examples are checked before writing (no machine paths, no raw secrets) and `/scan?example=demo` is the primary example.
- **Rejected:** a live scan on the landing page; screenshots of a real company's repository; hand-written example JSON.
- **Why:** visitors can see verified patches without waiting for a clone, and every number and diff on the site comes from a real run of the engine. The demo is generated, so it can be rebuilt when the rules change, and a test checks that the landing page's diff still matches the stored patch.

## D20. No regular expression with nested unbounded runs over attacker-sized text

- **Chosen:** a pattern that runs over a whole file (or any text a repository controls) must be linear. Two unbounded runs that can match the same characters (`\w*?…\w*`, `[^;]*…[^;]*`, `^\s*` with the `m` flag) are bounded (`\w{0,40}`), or the question is answered from the syntax tree instead (which helper names a module declares, whether a file starts with `"use client"`).
- **Rejected:** a timeout around regex calls (JavaScript can't interrupt a running regex: the whole server is frozen until it finishes); a separate worker per scan (more moving parts for a $0 host).
- **Why:** the round-3 review found three more patterns, one in the secret rules and two in the fix templates, where one crafted file froze the server for seconds to minutes. The syntax tree is already parsed for every patched file, and it is also more correct: a name in a comment is not a helper. Every new pattern now gets a timing test with a pathological input next to its normal tests.

## D21. Check the size of a clone's work tree before writing it

- **Chosen:** clone with `--no-checkout`, add up the blob sizes from `git ls-tree -r -l`, and only then check out (refusing repositories over the size cap or with more than 200,000 files).
- **Rejected:** relying on the watchdog that measures the folder every 1.5 s; a filesystem quota (not available on most free hosts).
- **Why:** git stores files compressed and deduplicated, so a few megabytes of download can become gigabytes on disk in less time than the watchdog takes to look. Counting before writing turns "stop it once it's too big" into "never start". The cost is one extra, fast git call per scan.

## D22. Caps that keep work proportional to what is shown

- **Chosen:** at most 25 history findings per file per commit (like the code rules), template patches of at most 20 KB of text (the same limit Fix PR accepts), and a bounded in-memory check before handing the rest to `git grep`.
- **Why:** each of these grew with the square of something a repository controls (old keys times old keys, keys times files), or produced output nobody could use (a megabyte patch that Fix PR would refuse). Capping at the point where more output stops helping the user keeps the scan's cost tied to the size of the report, not to the size of the attack.

## D23. Behind trusted proxies, only the proxies' own entry identifies the client

- **Chosen:** with `DRYDOCK_PROXY_HOPS=N`, the rate-limit key is the N-th `X-Forwarded-For` entry from the right of the whole header, and anything else (no entry, an invalid one) shares one `unknown` bucket. `X-Real-IP` is only consulted when no proxies are configured.
- **Why:** everything to the left of the proxies' entries was written by the client. Trimming the list before counting from the right, as the earlier code did, let a client push the real address out and choose its own key. A key the client can choose is not a rate limit.

## D24. Two patches conflict only when they change the same lines

- **Chosen:** `src/engine/fix/merge.ts` reduces each patch to the lines it really changes. Two patches collide only if those lines overlap, if they insert different code at the same spot (two different imports are fine), or if neighbours declare the same new variable. The identical edit made by two patches is made once. The combined download, the Fix PR dialog, the server's validation and the server's apply step all call the same function.
- **Rejected:** comparing whole patch regions, as before. A region includes three unchanged lines on each side, so fixes on neighbouring lines always "overlapped". Dropping the context lines instead: `git apply` and moved-code matching need them.
- **Why:** found by using the product. NodeGoat has three `eval()` calls on three consecutive lines. The report said 5 verified fixes, the download held 3, and only a screen reader announcement said so. Fix PR refused such patches too, partly because a fix's context lines still showed the neighbour's bug, and partly because it miscounted regions that end in a blank line. On NodeGoat, DVNA, Juice Shop and the demo app, the download now holds 45 of 45 verified fixes (39 before), and a re-scan after `git apply` finds exactly 45 fewer issues. If a patch does have to be left out, the page and the file now say so.
- **Limit:** in the download, each patch was verified on its own, not in combination. Fix PR re-checks the combined file on the server.

## D25. A clean re-scan is not a working app

- **Found by:** running NodeGoat before and after its five patches and sending both the same requests. The three attacks were blocked, but the redirect patch broke the "Learning Resources" menu link, and clearing a savings box saved 0 instead of showing an error.
- **Chosen, redirects:** `src/engine/fix/links.ts` searches the code and page templates (HTML, EJS, Pug, Vue and others, with size caps) for links that go through the redirect. An address in a real link is allowed by exact match, never by site, so it can't be used to reach another page. Text, comments and links on other sites are ignored, because a tutorial may show an attack URL. A link built from a variable becomes a warning naming the file and line. More than 10 addresses means no patch: a person should design that list.
- **Chosen, eval:** `Number(String(x).trim() || NaN)`, so an empty value is still "not a number". Plain `Number("")` is 0.
- **Chosen, wording:** the interface says "re-scanned fix" and "re-scan clean: finding gone", and says the app was not run. "Verified" suggested more than three static checks can prove. The code still uses `verified` for the flag.
- **Rejected:** running the scanned app to test a patch. Drydock never executes code it scans.
- **Limit:** links kept in a database, in emails or on other sites are invisible to the search. The follow-up on each redirect patch says so when nothing was found.

The project was renamed from Shipcheck to Drydock at the same time, because several other scanners use the old name. Settings moved from `SHIPCHECK_*` to `DRYDOCK_*`.
