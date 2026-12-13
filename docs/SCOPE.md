> **Historical document.** This is the original scope, written before any code and kept as it was then. What was actually built, and every decision since, is in [DECISIONS.md](DECISIONS.md), [WALKTHROUGH.md](WALKTHROUGH.md) and the [limitations page](../src/app/limitations/page.tsx).

# Shipcheck: Scope Document (v1)

*Working title. Check domain and GitHub name availability before committing. Alternatives: Preflight, Tripwire, Deadbolt.*

**Status:** Draft 1, discussion only. No code, structure or build steps are decided here.
**Owner:** Solo student builder. **Budget:** $0. **Dev machine:** RTX 5060 laptop (8 GB VRAM), 16 GB RAM.

---

## 1. One-line pitch

A zero-config security pre-flight check for people who ship AI-generated code. Paste a public GitHub repo, get the few issues that matter most, in plain English, with a verified fix.

## 2. Why this exists

Developers using Cursor, Claude and Copilot ship code faster than they can read it. The usual failures are leaked keys, missing auth, unsafe queries and permissive configs. Existing tools (Snyk, SonarQube, Semgrep, GitHub Advanced Security) are powerful but built for security teams. They are heavy to set up and noisy, and they don't say what to fix first or why it matters.

**Our wedge:** fewer findings, ranked, explained in plain language, each with a fix that has been re-checked.

## 3. Goals

1. **A working tool that real developers can use** on real JS/TS repos.
2. **A credible internship portfolio piece.** Credibility comes from measured results, an honest limitations page and clear engineering decisions, not from feature count.
3. **Costs $0 to build and run.**
4. **A complete learning record.** The build is documented so the builder can explain every decision in interviews.

## 4. Non-goals (explicitly out of scope)

- Competing with enterprise scanners on breadth or compliance.
- Supporting many languages. v1 scans **JavaScript and TypeScript only**.
- Scanning live websites or running any active or intrusive testing.
- Executing scanned code or installing scanned projects' dependencies, ever.
- Accounts, teams, dashboards, billing or scan history.
- A real exploit engine. The "exploit preview" is a labeled illustration only.

## 5. Target users

- **Primary:** solo and student developers shipping AI-assisted web apps (Next.js, Express, Supabase and Firebase style stacks).
- **Secondary:** reviewers evaluating the builder (recruiters, interviewers), who need to understand the project in about two minutes.

## 6. Product principles

1. **Deterministic detection, LLM explanation.** Rules find bugs. A model never decides whether a bug exists. It only explains and drafts fixes.
2. **Precision over recall.** A false positive in front of a user costs more trust than a missed low-severity issue. Ship fewer, better rules.
3. **Lead with the top three.** Show "fix these first" before any long list.
4. **Plain English first.** Standard identifiers (CWE) appear as footnotes.
5. **Every fix is verified.** A patch is shown only if re-scanning the patched code no longer reports the issue.
6. **The tool must be safe itself.** It is a security product, so abuse resistance and key handling are product features.
7. **Honest about limits.** A visible limitations page.

## 7. v1 scope: what we will build

| # | Capability | Notes |
|---|---|---|
| 1 | **Repo scan** from a public GitHub URL | Ignores dependency folders, lockfiles and build output. Caps on size and file count. |
| 2 | **Detection engine** | Wraps established open-source engines for code patterns and for secrets. Adds a small set of custom rules for AI-coding mistakes (see section 8). |
| 3 | **Ranking and score** | Severity breakdown and a score whose calculation is explained to the user. "Fix first" list of the top three. |
| 4 | **Git history secret hunt** | Scans recent commits (about the last 20) for keys or env files that were later deleted. Output includes how to rotate or revoke, since a code patch cannot un-leak a key. |
| 5 | **Plain-English "blast radius"** | One or two sentences per finding on real-world damage. |
| 6 | **Patch suggestion with verification** | Red/green diff. Shown only after the re-scan check passes. |
| 7 | **Copy-ready fix prompt** | A prompt the user can paste into their AI coding tool to apply the fix. |
| 8 | **Optional LLM layer** with swappable providers | Local model, user-supplied key, or none (see section 9). |
| 9 | **Hosted mode and local mode** | Same detection engine, different environment (see section 10). |
| 10 | **Published benchmark** | Results on known-vulnerable apps, with precision and recall. |

## 8. Detection scope for v1

Rules are chosen for **high precision** and relevance to AI-generated code. Target is roughly **8–12 rule families**, not dozens:

- Hardcoded secrets and keys, including copies in example or config files and AI-tool config files.
- Secrets in git history.
- Missing or inconsistent authentication or authorization on API routes.
- Injection risks in database queries and shell calls.
- Unsafe handling of user input in rendered output.
- Overly permissive CORS and similar configuration.
- Insecure defaults in auth and session setup.
- Client-exposed secrets (server-only values reaching the browser).

The exact list is finalized after testing against the benchmark apps. A rule that can't hit acceptable precision is dropped, not shipped.

## 9. LLM strategy ($0 constraint)

The LLM layer is **optional and swappable**. The product must remain useful with no model at all.

| Mode | Cost | Quality | Use |
|---|---|---|---|
| **None** | $0 | Deterministic findings and templated explanations | Default for hosted |
| **Local model** on the dev laptop | $0 | Small (about 7B-class) coder model; adequate, not great | Local mode, privacy story |
| **Bring-your-own key** | $0 to us | Best | Power users on hosted or local |
| **Pre-generated** for showcase repos | $0 | Best (generated once, offline) | Always-on demo |

Rules for keys: used per request only, never stored, never logged, never sent anywhere except the chosen provider.

Free-tier providers may be evaluated later, but limits change, so the product must not depend on them.

## 10. Hosted and local modes

- **Local mode:** runs on the user's machine, can scan private folders, can use the local model, and code never leaves the machine.
- **Hosted mode:** public repos only, strict size and rate limits, deterministic scan plus showcase results, LLM features through bring-your-own key. Must run on free infrastructure.
- **Open question (decide before building hosted mode):** which free infrastructure can run the scan engines. Serverless free tiers usually cannot run the required tools. Candidates to evaluate against their *current* terms include free container hosts and using a free CI runner as the scan worker. The deterministic engine must stay portable enough to run in either environment.

## 11. Fix PR (stretch within v1)

- Only for repositories the user **owns or can write to**, through the user's GitHub authorization with the minimum permission needed.
- Demonstrated on a repository the builder controls.
- If this slips, v1 still ships. It is the first feature to cut.

## 12. Safety and abuse rules for the tool itself

- Scanned code is **hostile input**. It is never executed and never built, and no install scripts run.
- Hard caps on repo size, file count, file size and scan time.
- Rate limiting on hosted mode. Public repos only.
- Do not publicly list or display other people's discovered live secrets. Show them redacted, and show full values only to the user who is scanning their own repo in local mode.
- Findings about third-party repos are handled responsibly. The tool is for the owner of the code.
- No active probing of any website.

## 13. Quality bar (definition of done for v1)

1. Measured against at least **two known-vulnerable JS/TS apps** and **three or more real open-source repos** with results written up honestly: true positives, false positives, misses.
2. Top-three "fix first" output is correct on the benchmark apps.
3. Every shown patch passes the re-scan verification.
4. Hosted demo loads in seconds and works with no LLM available.
5. Scan of a typical mid-size repo completes in a reasonable time on the dev laptop.
6. Limitations page written.

## 14. Roadmap (phases, with exit criteria, not instructions)

| Phase | Outcome | Done when |
|---|---|---|
| **A. Core scanner** | Scan, filter, detect, rank on JS/TS | Benchmark apps scanned; precision measured |
| **B. Secrets and history** | History hunt plus rotation guidance | Finds seeded deleted secrets in a test repo |
| **C. Explain and fix** | Blast radius, patches, verification, fix prompts | Patches verified by re-scan on all benchmark findings that get one |
| **D. Interface** | Clear UI: score, top three, diffs, attack-path view | A stranger can use it without instructions |
| **E. Modes** | Local mode with local model; hosted mode on free infra | Both modes demonstrably work |
| **F. Proof and polish** | Benchmark write-up, limitations page, demo video, README | Reviewer can grasp it in two minutes |
| **G. Stretch** | Fix PR on owned repos | Real PR opened on the builder's own repo |

**Attack-path view:** included in phase D but limited to flows the engine can genuinely trace (same file or function). Anything beyond that is clearly labeled as illustrative, not detected.

**v2 ideas (not committed):** Python support, more rule families, GitHub App, CI integration, additional model providers.

## 15. Risks and mitigations

| Risk | Mitigation |
|---|---|
| False positives destroy trust | Precision-first rule selection; benchmark gate before any rule ships |
| Local 7B model writes poor patches | Verification re-scan filters bad patches; no-model mode still useful |
| No free host can run the engines | Decide in section 10 before phase E; local mode remains the fallback |
| Hosted abuse or cost | Caps, rate limits, public-only, deterministic-only default |
| Scope creep | This document; new ideas go to v2 unless they replace something |
| Secret handling mistake in a security product | Keys never stored or logged; reviewed explicitly before launch |
| Name or trademark clash | Check availability before public launch |

## 16. Success metrics (for internships)

- A live link, a 60–90 second demo video and a clear README.
- Two or three resume-ready numbers from the benchmark.
- A written design-decisions page and the limitations page.
- The builder can explain every major choice, covered by the learning record below.

## 17. Learning record

A running **decision log** is kept throughout: what was chosen, what was rejected, and why. After completion, it is turned into a full walkthrough of every procedure, written for the builder's own understanding and interview preparation. Framework and tooling choices are explained at the point they are made.

## 18. Open decisions

1. Final product name.
2. Free hosting approach for hosted mode (section 10).
3. Exact rule families and engine choices (settled during phase A using benchmark results).
4. Which local model to use, chosen against what fits the 8 GB GPU and 16 GB RAM.
5. Whether Fix PR makes v1 or slips to v1.1.
