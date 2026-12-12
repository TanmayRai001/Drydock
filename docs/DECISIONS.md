# Decision log

A running record of what was chosen, what was rejected, and why. Read it top to bottom to understand how Shipcheck was built. Each entry answers the interview question "why did you do it that way?"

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
