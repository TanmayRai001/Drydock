# Drydock: a learning walkthrough

This guide explains how Drydock works, why it was built this way, and how to talk about it. It is
written for the person presenting the project: you should come out of it able to explain every part
in an interview, and to rebuild or extend it.

Drydock was built with AI coding agents, directed and reviewed by you. Nothing here asks you to
pretend otherwise. What interviewers care about is whether you understand the system, can defend its
decisions and know its limits. This guide gets you there, as long as you open the code next to it.

Everything below was checked against the code at commit `e065a54`. Paths are relative to the
repository root. Where a line number is given (`src/engine/score.ts:38`), it points at the start of
the function named. Decision numbers such as [D7] link to the decision log, [DECISIONS.md](DECISIONS.md).

## Contents

1. [How to use this guide](#1-how-to-use-this-guide)
2. [The product in one page](#2-the-product-in-one-page)
3. [Architecture map](#3-architecture-map)
4. [Follow one scan end to end](#4-follow-one-scan-end-to-end)
5. [Deep dives](#5-deep-dives)
6. [The web app](#6-the-web-app)
7. [Testing strategy](#7-testing-strategy)
8. [Shipping](#8-shipping)
9. [The three review rounds](#9-the-three-review-rounds)
10. [How to extend it](#10-how-to-extend-it)
11. [Interview prep](#11-interview-prep)
12. [Glossary and what to study next](#12-glossary-and-what-to-study-next)

---

## 1. How to use this guide

**Reading order.** Read sections 2 to 4 in one sitting: they give you the whole system. Then read
the deep dives in section 5 one at a time, each with its source file open. Sections 9 and 11 are
for interview preparation.

**Open alongside:**

| Keep open | Why |
|---|---|
| `src/engine/types.ts` | The contract. Every other file passes `Finding`, `ScanResult` and `SourceFile` around. |
| `src/engine/scan.ts` | The pipeline. Section 4 follows it top to bottom. |
| [DECISIONS.md](DECISIONS.md) | The "why" for every major choice (D1 to D25). This guide links to it instead of repeating it. |
| `src/data/examples/demo.json` | A real scan result. Every worked example below uses its numbers. |

**Do these once before an interview.** They turn "the agent wrote it" into "I ran it and saw it":

```bash
npm install
npm test                                   # 584 tests, about 8 seconds
npm run dev                                # then open http://localhost:3000/scan?example=demo
npx tsx scripts/make-demo-repo.ts /tmp/notes-api
npm run scan -- /tmp/notes-api             # score 0, grade F, 12 findings, as in demo.json
cd /tmp/notes-api && git log --oneline -- .env && git show e04f550:.env   # the "deleted" key is still there
```

The last line is the whole point of the git history hunt, in one command.

---

## 2. The product in one page

**The problem.** People ship code written quickly with AI assistants. They ship it faster than they
read it. The common mistakes are leaked keys, injection, unsafe HTML and permissive configuration.
Professional scanners (Snyk, SonarQube, Semgrep, GitHub Advanced Security) find these, but they are
built for security teams: heavy to set up, noisy, and they rarely say what to fix first or why.

**The user.** A solo or student developer about to ship a JavaScript or TypeScript web app
(Next.js, Express, Supabase or Firebase style). A secondary audience is a reviewer who has two
minutes to understand the project. (The original scope document, written before any code, is
[SCOPE.md](SCOPE.md); what changed since is recorded in [DECISIONS.md](DECISIONS.md).)

**What it does.** You paste a public GitHub URL. Drydock clones it safely, reads the JS/TS and
config files, and reports:

- leaked secrets, including keys deleted from the code but still in the last 20 commits;
- injection (SQL, NoSQL, shell, `eval`), unsafe rendering, open redirects and path traversal, with
  the path from user input to the dangerous call shown when it was traced;
- weak JWT, session, CORS and password-hash setup;
- a score out of 100 with every deduction listed, and the three findings to fix first;
- a plain-English explanation for each finding, a fix prompt to paste into your own AI tool, and,
  where a template exists, a **verified patch**: a diff Drydock applied to a copy and re-scanned.

Optional extras: an AI layer that rewrites explanations and drafts patches (re-verified), and
Fix PR, which opens the patches as a pull request on a repository you can push to.

**Non-goals (deliberately out of scope).** Many languages (JS/TS only, [D1]); enterprise breadth or
compliance; scanning live websites or any active testing; running, building or installing scanned
code, ever; accounts, dashboards or scan history; a real exploit engine.

**The four principles that shaped everything:**

| Principle | What it means in the code | Decisions |
|---|---|---|
| **Rules decide, models explain** | Only deterministic rules create findings. The AI layer can rewrite text and draft a patch, nothing else. | [D4], [D17] |
| **Precision over recall** | A false alarm costs more trust than a missed low-severity bug. Rules with tricky negative tests; a published benchmark; noisy rules lowered to medium confidence. | [D3], [D5] |
| **Verified or not shown** | A patch appears only if the patched code parses, the finding is gone, and nothing new appears. | [D15], [D16] |
| **The tool must be safe itself** | Scanned repositories, request bodies, AI replies and GitHub responses are all hostile input. | [D6], [D7], [D20] to [D23] |

---

## 3. Architecture map

```
 BROWSER  (React client components, src/components/)
   ScanApp.tsx ── POST /api/scan ──┐   FixSection.tsx ── POST /api/fix ──┐   FixPrDialog.tsx ── POST /api/fix-pr ──┐
   reads NDJSON progress, renders  │   (AI explanation + patch)          │   (token pasted for one request)      │
   Report.tsx                      │                                     │                                       │
 ──────────────────────────────────┼─────────────────────────────────────┼───────────────────────────────────────┼──
 NEXT.JS ROUTE HANDLERS (src/app/api/*/route.ts): thin. Check origin, rate limit, read body, call helpers.
                                   ▼                                     ▼                                       ▼
 SERVER HELPERS (src/server/)   scan/: body, client-key,         fix/: validate, protocol,             github/: validate, client,
                                limits, validate-target,          ai-status                             apply, markdown, fix-pr
                                errors, protocol
                                   ▼                                     ▼                                       ▼
 ENGINE (src/engine/, no Next.js imports)
   scan.ts: scanTarget()          llm/index.ts: runAiFix()               fix/recheck.ts: recheckFile()
     fetch.ts   safe clone          policy, prompt, parse, net (SSRF)      (re-runs the rules on each patched file)
     files.ts   file walk           providers: anthropic, ollama,
     detectors/ secrets, history,   openai-compatible
                code (AST + taint)  fix/: patchFromReplacement()
     score.ts   score, top three
     fix/       context, prompts, templates, verify
                                   ▼                                     ▼                                       ▼
 OUTSIDE WORLD                  git binary → github.com          Ollama (local) or the user's          api.github.com
                                temp folder on disk              Anthropic / OpenAI-compatible host     (Git Data API)
```

**Why the engine has no Next.js dependency.** Nothing in `src/engine/` imports `next`,
`src/server/` or `src/components/` (check with `grep -rn "from \"next" src/engine`). That gives three
things:

1. **The CLI uses the same engine.** `scripts/scan.ts` calls `scanTarget` and `scanDirectory` directly,
   and so do the benchmark script and the tests. One engine, three front doors.
2. **It can move.** The scope document considered running scans on a free CI runner or a worker
   ([DEPLOY.md](DEPLOY.md), "Where to host it"). A framework-free engine makes that a packaging job,
   not a rewrite ([D2]).
3. **The browser never gets the scanner.** Client code imports only `src/engine/types.ts`, the rule
   catalog (`src/engine/rules/catalog.ts`, plain text) and the pure URL parser
   (`src/engine/github-url.ts`). The round-1 review confirmed no `child_process`, Babel or secret
   patterns in `.next/static`.

**The contract first.** `src/engine/types.ts` was written before any feature ([D12]). Read it now:
`Finding` (one issue: rule, severity, file, line, redacted snippet, optional `flow`, `context`,
`patch`, `fixPrompt`), `ScanResult` (score, grade, deductions, counts, `topIds`, findings, stats,
notes), `SourceFile` (a file the engine decided to scan) and `Detector` (a function from
`ScanContext` to findings that "never touch the network and never execute code").

---

## 4. Follow one scan end to end

This follows `https://github.com/OWASP/NodeGoat` from the form to the rendered report.

### Step 1. The form validates the URL

- **What:** `submit` in `src/components/scan/ScanApp.tsx` trims the input and calls
  `normalizeGitHubUrl` (`src/server/scan/target.ts`), which accepts friendly forms (`owner/repo`,
  `github.com/owner/repo`) and hands the result to `parseGitHubUrl` (`src/engine/github-url.ts:37`).
  On success the page navigates to `/scan?repo=...`. `ScanRoute.tsx` reads the query string and
  remounts `ScanApp` with a new `key`, which starts the scan.
- **Decision:** one URL parser shared by the form, the API and the engine (review finding S14). Before
  that, the form and the engine disagreed about which URLs were valid.
- **Defends against:** credential smuggling (`https://user@...`), ports, `%`-encoding and backslash
  tricks, `ssh://` and `file:` URLs, and other hosts. The parser is hand-written against an allow-list
  instead of `new URL()`, because URL normalisation is exactly where bypasses hide.
- **Detail worth knowing:** an absolute folder path typed into the form is sent as-is (local mode),
  but it is never put in the address bar. So a link can't start a local scan.

### Step 2. `POST /api/scan` checks the request before doing any work

`POST` in `src/app/api/scan/route.ts:42` runs these checks in order. Each one is cheap and
happens before anything expensive:

| Check | Code | Defends against |
|---|---|---|
| Refuse `Sec-Fetch-Site: cross-site` | route.ts | Another website driving your scanner from a visitor's browser |
| Rate-limit key from the client address | `clientKey` in `src/server/scan/client-key.ts` | Forged `X-Forwarded-For` ([D23]) |
| 30 requests per client per 10 minutes, even invalid ones | `SlidingWindowLimiter` in `src/server/scan/limits.ts` | Request floods |
| JSON only, body read with a hard 2 KB cap | `readScanBody` in `src/server/scan/body.ts` | Huge bodies, including ones with a lying `Content-Length` |
| Target validated again on the server | `validateTarget` in `src/server/scan/validate-target.ts` | Anything the browser check missed; local paths unless `DRYDOCK_ALLOW_LOCAL=1` |
| 5 scans per client and 60 overall per 10 minutes | the two other limiters, `LIMITS` in `src/server/scan/protocol.ts` | Abuse, and the case where the per-client key is forged |

The target is validated **before** a rate-limit slot or scanner slot is used, so bad input can't
waste capacity.

### Step 3. The response is a stream of NDJSON

- **What:** the handler returns a `ReadableStream`. Each event is one JSON object on its own line
  (NDJSON): zero or more `{"type":"progress","stage":"clone"}`, then exactly one `result` or
  `error` line. The wire format is documented at the top of `src/server/scan/protocol.ts`. The
  browser side is `runScan` in `src/components/scan/client.ts`: it reads chunks, splits on `\n` and
  parses each line.
- **Concurrency:** `ScanSlots` (a counting semaphore in `limits.ts`) lets 2 scans run at once with a
  queue of 4 that waits up to 30 seconds. The slot is released in a `finally`.
- **Timeouts and cancel:** a 120 s timer aborts the scan through an `AbortController`. If the browser
  disconnects (`request.signal`) or stops reading (the stream's `cancel()`), the same controller aborts
  the scan, and the engine checks the signal between stages.
- **Errors:** `classifyError` (`src/server/scan/errors.ts`) maps anything thrown to a fixed code and
  a fixed message. Raw error text never reaches the client; `cleanDetail` strips server paths from
  progress details.
- **Decision:** [D10]. Real progress with no database, no job queue and no polling.

### Step 4. Safe clone

`scanTarget` (`src/engine/scan.ts:227`) calls `acquireTarget`, then `cloneRepo`
(`src/engine/fetch.ts:272`). This is the most security-sensitive code in the project.

1. `git` is started with `spawn` and an argument array, never a shell string, so no shell can
   interpret the URL. The URL always comes after `--`, so it can't be read as an option.
2. Every call gets `SAFE_GIT_CONFIG` (`fetch.ts:56`): HTTPS only (`protocol.allow=never` plus
   `protocol.https.allow=always`), no credential helper, no extra auth header, hooks pointed at the
   null device, `core.symlinks=false`, no submodule recursion, no fsmonitor.
3. `gitEnv` (`fetch.ts:83`) builds an **allow-listed** environment: `PATH`, `HOME`, temp dirs, proxy and
   CA variables only. The host's global and system git config are ignored (`GIT_CONFIG_GLOBAL=/dev/null`,
   `GIT_CONFIG_NOSYSTEM=1`), prompts are off, LFS downloads are skipped.
4. The clone is `--no-checkout --depth 20 --single-branch --no-tags`. Before writing any files,
   `git ls-tree -r -l -z` lists every blob with its size. `workTreeBytes` (`fetch.ts:369`) adds them up.
   If the pack plus the work tree is over 150 MB, or there are more than 200,000 files, the scan stops
   before checkout ([D21]).
5. A watchdog measures the folder every 1.5 s, the whole clone shares a 60 s deadline, and on timeout
   the whole process group is killed (`killTree`). The temp folder is removed in a `finally`.

**Defends against:** a repository that runs code through hooks; symlinks that point at server files;
a server whose own git credentials could be borrowed to clone private repositories (review S6);
"zip bombs" in git form, where a tiny compressed blob expands to gigabytes on checkout (review T5).

### Step 5. File walk

`collectFiles` (`src/engine/files.ts:128`) decides what the detectors see.

- `lstat`, not `stat`: a symlink is reported as a symlink and skipped. Files are then opened with
  `O_NOFOLLOW` (`readTextFile`), so a path swapped for a symlink after the walk is refused.
- Skips dependency and build folders (`SKIP_DIRS`), lockfiles, `.min.js`, `.map` and `.d.ts`.
- `classifyPath` sorts files into `code` (`.js .jsx .ts .tsx .mjs .cjs`), `env` (`.env`, `.env.*`) and
  `config` (small JSON/YAML/TOML, `.npmrc`, key files, and AI-tool files such as `.cursorrules`,
  `CLAUDE.md`, `mcp.json`, because people paste keys into those).
- Caps: 3,000 files, 40 MB total, 512 KB per file, 128 KB per config file, 200,000 directory entries.
  When capped, env and config files win over app code, and app code wins over tests (`priority`).
- Binary files (a NUL byte in the first 8,000 bytes) and minified code are skipped.
- `isTestPath` (`src/engine/util.ts`) marks tests, fixtures, examples, docs and demos. Their findings
  are shown but not scored.

### Step 6. Secrets

`detectSecrets` (`src/engine/detectors/secrets.ts:712`) runs `secretsForFile` on each file. An `.env`
that git does not track (it's in `.gitignore`) is skipped: that is where secrets belong. Deep dive in
[5a](#5a-secret-detection-and-redaction).

### Step 7. Git history

`scanHistory` (`src/engine/detectors/history.ts:196`) reads the added lines of the last 20 commits
and reports keys that are **no longer** in the current files ([D8]). Deep dive in
[5b](#5b-git-history-hunting).

### Step 8. Code rules

`analyzeCodeAsync` (`src/engine/detectors/code.ts`) parses every code file with Babel first (a
project-wide index of literal secrets in config files needs every syntax tree), then walks each tree
once, running every rule's checkers. It yields to the event loop between files, honours the abort
signal and stops starting new files after a 60 s budget. If the detector crashes, `runCodeDetector`
in `scan.ts` retries file by file so one bad file only loses its own findings. Deep dive in
[5c](#5c-asts-babel-and-intra-function-taint).

### Step 9. Clean up, score and order

In `scanDirectory` (`src/engine/scan.ts:113`), after the detectors:

1. Findings with a rule id missing from the catalog are dropped (`knownRules`), so the UI can always
   explain a finding.
2. Duplicate ids are removed. Ids are hashes of rule, file, line and a detector-chosen extra, such as the column
   for code findings (`findingId` in `src/engine/util.ts`), so the same issue keeps its id across scans.
3. `scrubFindings` (`scan.ts:173`) re-redacts every text field of every finding. This is the last line
   of defence for [D7] (review S1).
4. `sortFindings` orders by severity, then confidence, then traced-or-not, then app-before-test.
5. Only the first 500 are listed (`MAX_LISTED_FINDINGS`). The score still counts all of them.
6. `scoreFindings` and `pickTop` (`src/engine/score.ts`). Deep dive in [5d](#5d-the-score).

### Step 10. Fixes and verification

`attachFixesAsync` (`src/engine/fix/index.ts:225`) gives each listed finding a captured code region
(`context`, at most 6 KB), a fix prompt and, where a template exists, a patch that must pass
verification. It has a 20 s budget and 3 s per finding. Deep dive in
[5e](#5e-patch-templates-and-what-verified-means).

### Step 11. The report renders

- The `result` event arrives. `ScanApp` switches to the results view, moves keyboard focus to the
  report's `h1`, and announces "Scan complete. Score ..." in a polite live region.
- `Report.tsx` renders the score, the deductions table, "Fix these first" (the three `topIds`), and
  the full list. `FindingItem.tsx` shows the snippet, the traced flow (`FlowChain.tsx`, labelled
  "Traced inside one function", [D5]) and the rule text from the catalog. `FixSection.tsx` shows the
  diff and the "Verified: re-scan clean" badge.
- Everything is rendered as React text, so repository content is escaped. The app has no
  `dangerouslySetInnerHTML`. The Markdown export (`src/components/scan/markdown.ts`) wraps
  repository text in code spans whose fence is longer than any backtick run inside it (review S7).

---

## 5. Deep dives

### 5a. Secret detection and redaction

**How a provider pattern works.** `PROVIDER_RULES` (`src/engine/detectors/secrets.ts:133`) is an
ordered list of regular expressions, one per key format. A Stripe live key looks like this:

```ts
// src/engine/detectors/secrets.ts
{ provider: "stripe-live", label: "Stripe live secret key",
  re: /\b((?:sk|rk)_live_[A-Za-z0-9]{20,247})\b/g, severity: "critical", prefix: /^(sk|rk)_live_/ },
```

`findSecrets` (`secrets.ts:305`) runs each pattern and, for every match:

1. Strips the known prefix and asks `isPlaceholder` (`secrets.ts:60`) whether the rest is obviously
   fake: `xxxx`, `your_`, `<...>`, `changeme`, `example`, `${`, `process.env`, keyboard runs such as
   `12345678`, or fewer than 6 distinct characters in 12 or more.
2. Runs the rule's optional `check`. Examples: an AWS key id becomes critical only when a 40-character
   secret sits within a few lines (`nearbyAwsSecret`); a Supabase JWT counts only if its decoded payload
   says `role: "service_role"`; a database URL counts only with a real-looking password on a non-local,
   dotted host (`realDbCredential`).
3. Deduplicates by a **fingerprint** (the value itself, or a slice from the middle of a multi-line PEM
   body), so one key reported on two lines is one finding.

This is why provider patterns are `confidence: "high"`: the format itself is strong evidence.

**How the entropy rule works.** Many secrets have no fixed prefix (`JWT_SECRET = "..."`). For these,
`genericCandidate` (`secrets.ts:278`) needs all of:

- a secret-looking **name** (`secret`, `token`, `api_key`, `password`...) that is not a known
  non-secret name (`url`, `path`, `label`, `timeout`, `public`...);
- a value of at least 20 printable characters that is not a placeholder, URL, path, plain word,
  blockchain address or code fragment;
- **Shannon entropy** of at least 3.5 bits per character. `shannon` (`secrets.ts:41`) counts how often
  each character appears and computes `-Σ p·log2(p)`. Random keys spread over many characters and
  score high; words and repeats score low.

Worked numbers (run through `shannon`): `password123password123` scores 3.28 (rejected),
`notes-api-jwt-secret-2026` scores 3.78 (reported), a random 24-character mixed-case string scores
about 4.6. Generic hits are `medium` severity and `medium` confidence ("needs review"), capped at
5 per file.

**Demo example.** The demo's `server/auth.ts:4` holds `const JWT_SECRET = "notes-api-jwt-secret-2026"`.
The generic rule reports it as "Possible hardcoded secret in source code" with the evidence
`JWT_SECRET = "note••••••••••••••••" (random-looking, 3.8 bits/char)`. Separately, the `auth.jwt`
code rule reports line 7, where the literal is passed to `jwt.sign`.

**Env files and client exposure.** `parseEnv` reads `KEY=value` lines. A tracked, non-example `.env`
with sensitive entries becomes one `secret.env-committed` finding. A name such as
`NEXT_PUBLIC_STRIPE_SECRET_KEY` becomes `secret.client-exposed`: the `NEXT_PUBLIC_`, `VITE_`,
`REACT_APP_` and similar prefixes make bundlers copy the value into the browser JavaScript, while
`SECRET`, `PRIVATE`, `TOKEN` and similar words say it shouldn't be there (`isClientExposedSecretName`).

**Redaction ([D7]).** A full secret never leaves the engine. Three layers:

1. `redact` (`src/engine/util.ts:24`) keeps at most 4 characters (a quarter of the value for short
   ones) and masks the rest: `sk_l••••••••••••••••`.
2. Every detector redacts what it reports: `redactedSnippet` redacts each raw line **before** cutting
   it to 240 characters (cutting first could leave most of a key visible, review S1), and env-file
   snippets mask every value (`maskEnvLine`).
3. `scrubFindings` (`secrets.ts:560`) runs once over all findings at the end of the scan. For each
   finding it collects every secret value in the file it points at (`secretValuesIn`) and every
   secret pattern inside the text itself, and redacts titles, evidence, snippets, flow steps and
   commit messages. A future rule that forgets to redact still can't leak.

The test `tests/review/redaction.test.ts` builds a git repository holding about 19 fake secrets of
every kind, scans it, and asserts that no value and no 10-character slice of one appears in the JSON
or Markdown output. Test secrets are generated at run time from a seeded generator
(`tests/engine/helpers.ts`), so the repository itself never contains a realistic key.

### 5b. Git history hunting

**The idea ([D8]).** Deleting a file in a new commit does not erase it from old commits. Anyone with
a clone can run `git show <old-sha>:.env`. Developers often believe a deleted key is safe. Drydock
reports exactly that case, and only that case: keys still in the code are already reported by the
secret rules, so reporting them twice would be noise.

**How `scanHistory` works** (`src/engine/detectors/history.ts:196`):

1. `git rev-list --max-count=20 HEAD` picks the last 20 commits. (Counting with a pathspec on
   `git log -n` would count only commits that touch matching files and reach further back.)
2. One `git log` call prints those commits as patches: `--no-walk=unsorted -p --unified=0
   --diff-filter=d --no-ext-diff --no-textconv --no-renames`, with dependency folders and lockfiles
   excluded by pathspec. `--unified=0` drops context lines. `--diff-filter=d` (lower-case) leaves out
   deleted files, because a deletion has no added lines. `--no-ext-diff --no-textconv` stop the
   repository's `.gitattributes` from running a diff program.
3. `parseLog` (`history.ts:99`) turns the text into blocks: one per commit per file, holding only
   added lines with their real line numbers (read from the `@@ -a,b +c,d @@` hunk headers). File names
   with odd characters arrive C-quoted (`"conf\nprod.env"`); `unquoteGitPath` decodes them in one pass
   (review T9).
4. `findSecrets` runs on each block. Each key keeps its **earliest** commit, because that is when it
   leaked. At most 25 findings per file per commit ([D22], review T4).
5. `stillPresent` (`history.ts:146`) asks whether each fingerprint still occurs in the current files.
   It checks in memory when that is cheap, and otherwise passes all patterns to one
   `git grep -F -f -` through standard input (so secrets never appear in a process argument list).
6. What is gone becomes a `secret.history` finding with the commit sha, date and redacted subject.
   A deleted `.env` with real values gets its own critical finding.

**Shallow clone subtlety.** The clone has depth 20, so the oldest fetched commit has no parent and
diffs as the entire tree. That is expected: most of its content is still present and gets filtered
out by step 5.

**Demo example.** The demo repository (`scripts/make-demo-repo.ts`) has ten commits. Commit 3,
`e04f550` "Add Stripe checkout for the Pro plan", adds `.env` with a fake live Stripe key. Commit 7
removes `.env`. The scan reports two critical findings: "Stripe live secret key was removed from .env
but is still in git history" (`.env:4`, evidence `sk_l•••••••••••••••• (added in commit e04f550)`), and
".env with real credentials was deleted but is still in git history". Their fix prompt starts with
"Rotate/revoke this key first", because no code change un-leaks a key ([D16]).

The fake key is built at run time (`"sk" + "_live_" + "DRYDOCKDEMO" + seeded letters`), so it never
appears literally in the Drydock repository.

### 5c. ASTs, Babel and intra-function taint

**What an AST is.** An abstract syntax tree is the structure a parser builds from source text. The
line `db.query("SELECT ..." + id)` becomes a `CallExpression` whose `callee` is a `MemberExpression`
(`db` . `query`) and whose first argument is a `BinaryExpression` (`+`) with a `StringLiteral` and an
`Identifier`. Rules that look at this tree can tell a call from a comment, a string from a variable,
and `db.query` from `map.get`. Regular expressions over raw text can't.

**Parsing.** `parseSource` (`src/engine/detectors/code/parse.ts`) uses `@babel/parser` with
`errorRecovery: true` and tries plugin sets in turn (TypeScript, JSX, Flow, decorators), so slightly
broken or unusual files still produce a tree. Files over 300 KB, vendor paths and minified files are
skipped (`skipReason`).

**The walk.** The project does not use `@babel/traverse` to walk the tree. `Analyzer`
(`src/engine/detectors/code/analyzer.ts:29`) walks it itself, in source order, using Babel's
`VISITOR_KEYS` to find child nodes. Each rule registers checkers by node type:

```ts
// src/engine/detectors/code/rules/injection.ts
{ id: "inject.sql", on: { CallExpression: checkSql, OptionalCallExpression: checkSql } },
```

The analyzer calls every registered checker as it reaches each node (`check`), wrapped in `try` so a
rule bug can't stop the scan. A walk in source order matters for taint: by the time the walker reaches
a call, every earlier assignment in the function has been recorded.

**Taint, in three words.** *Taint analysis* tracks values an attacker controls.

- A **source** is where attacker input enters: `req.query`, `req.body`, `req.params`, headers,
  cookies, `searchParams.get(...)`, Next.js `params` and `searchParams`, server-action arguments,
  `location.hash` (`sourceAt`, `src/engine/detectors/code/taint.ts:56`).
- A **pass** step is a variable the value moves through: `const id = req.query.id`, `id.trim()`,
  a template string that contains it (`taintOf`, `taint.ts:131`, and `carry` in `analyzer.ts:365`).
- A **sink** is a dangerous call: `db.query`, `exec`, `eval`, `res.redirect`, `fs.readFile`,
  `dangerouslySetInnerHTML`.

A finding with a traced flow says "user input X reaches dangerous call Y, through these variables".

**State per function.** When the walker enters a function (`enterFunction`, `analyzer.ts:184`), it
creates an `FnCtx` (`src/engine/detectors/code/model.ts`) with its own `Scope`. The scope maps each
variable name to a `VarState`: its taints, whether it is provably safe, and its *shape* (the literal
text of a string being built plus the parts that could not be proven safe, `shapeOf` in
`taint.ts:360`). `enterFunction` also decides which parameters are the request: `req`/`request` by
name, the first parameter of a function passed to `app.get(...)` and similar (`markRouteHandlers`),
parameters typed `Request`/`NextRequest`, destructured `({ query, body })`, and exported `GET`/`POST`
in a Next.js `route.ts`.

**One rule traced end to end: `inject.sql` on the demo.** The demo's `server/routes/notes.ts`:

```ts
16  notesRouter.get("/:id", async (req, res) => {
17    const id = req.params.id;
18    const { rows } = await pool.query(`SELECT * FROM notes WHERE id = ${id}`);
```

1. Line 16: the walker meets a `CallExpression` whose method is `get`. `markRouteHandlers` records
   the arrow function as a route handler. Entering it, `req` joins `reqNames` and `res` joins
   `resNames`.
2. Line 17: a `VariableDeclarator`. `bindPattern` asks `taintOf(req.params.id)`. `sourceAt` matches
   `req.params` (a request name plus a known field) and creates a taint of kind `params`. The member
   access `.id` extends its label to `req.params.id`. `carry` binds it to `id`. Because the source
   appeared in this same expression, no extra "pass" step is added.
3. Line 18: a `CallExpression` reaches `checkSql` (`rules/injection.ts:45`). The method is `query`
   (in `SQL_METHODS`). The receiver `pool` matches `DB_RECEIVER`. `shapeOf` of the template literal
   gives text `SELECT * FROM notes WHERE id = ` with one unsafe part, `id`, so it is a *built* string,
   and the text matches `SQL_TEXT` (`select ... from`). `taintFor(arg, "sql")` finds the taint carried
   by `id`.
4. No validation call mentioned `id` (`isGuarded` is false), so confidence is `high`. `fc.report`
   (`model.ts`) builds the finding: title "SQL query built from req.params.id", a redacted snippet, and
   the flow `source L17 req.params.id → sink L18 pool.query(…)`.

The unit test `tests/code/injection.test.ts` shows a longer flow, with pass steps:
`source:3:req.query.id > pass:4:userId > pass:5:sql > sink:6:pool.query(…)`.

**What lowers or clears taint.** Sanitisers and number conversions (`parseInt`, `Number`,
`escapeHtml`, `basename` and others in `SAFE_CALLS`) make a value safe. `encodeURIComponent` clears
taint for some sink contexts only (`ENCODERS`). Passing a value to a validation-looking call
(`isInt(id)`, `re.test(x)`, `allow.includes(url)`, `noteGuards` in `analyzer.ts:464`) lowers
confidence to `medium` but does not remove the finding: Drydock can't check that the validation is
correct. `allowed.includes(x) ? x : "default"` is treated as an allow-list and clears it.

**Why only inside one function ([D5]).** Following values across functions and files is what
commercial tools spend years on. Inside one function the analysis is small enough to be correct, and
the UI can honestly say "Traced inside one function". The cost is real, and the benchmark names it:
Juice Shop's two `path.traversal` false positives come from a check that lives in another function.

**Untraced findings.** Some rules also report a dangerous call whose argument is *built* from
something not provably safe, even without a traced source (for example SQL text with `${x}` where `x`
is a function parameter). These come out at `medium` confidence with no flow. `xss.dangerous-html`
works this way and is the noisiest rule (3 of its 10 Juice Shop reports were false alarms).

### 5d. The score

`scoreFindings` (`src/engine/score.ts:38`) is deliberately simple, so the UI can explain it in one
sentence ([D9]):

- weights: critical 25, high 12, medium 5, low 2;
- per rule, the heaviest finding costs its full weight and each extra one costs 40% of its weight;
- a rule can cost at most 2 × the weight of its heaviest finding;
- findings in test code are counted in the severity totals but not scored;
- `score = max(0, round(100 − total))`; grades A ≥ 90, B ≥ 75, C ≥ 60, D ≥ 40, F below.

**The demo's actual numbers** (`src/data/examples/demo.json`):

| Rule | Findings | Points |
|---|---|---|
| `secret.history` | 2 critical | 25 + 0.4 × 25 = **35** |
| `inject.code`, `inject.command` | 1 critical each | 25 + 25 = **50** |
| `auth.jwt`, `config.cors`, `inject.sql`, `path.traversal`, `secret.client-exposed` | 1 high each | 5 × 12 = **60** |
| `redirect.open`, `secret.hardcoded`, `xss.dangerous-html` | 1 medium each | 3 × 5 = **15** |
| **Total** | 12 findings (4 critical, 5 high, 3 medium) | **160** → score 0, grade **F** |

A less broken example is the landing-page mock (`src/components/site/AppFrame.tsx`, checked in the
round-1 review): 1 critical (25), 2 high (12 + 12), 2 medium of the same rule (5 + 2) and 1 low (2)
cost 58 points, so the score is 42, grade D.

**Why diminishing repeats and a cap.** Ten copies of one mistake are one mistake to fix. Without the
cap, ten `high` findings of one rule would cost 120 points; with it they cost 12 + 9 × 4.8 = 55.2,
capped at 24.

**Fix these first.** `pickTop` (`score.ts:89`) takes up to three non-test findings, highest severity
first. Within a severity tier it prefers rules not yet picked, so three copies of one critical
mistake don't crowd out a different critical one. For the demo that gives the shell command, the
`eval`, and the deleted Stripe key.

### 5e. Patch templates and what "verified" means

**A template** is a function `(ctx) => { edits, summary, followUps } | null`
(`src/engine/fix/templates/types.ts`). It returns `null` whenever it isn't confident. `TEMPLATES` in
`src/engine/fix/templates/index.ts` maps 12 rule ids to templates; `secret.*` rules have none ([D16]).

**The redirect template looks at links first** (`redirectTemplate` in `web.ts`, `src/engine/fix/links.ts`).
Blocking every outside address would break an app's own links, so it searches the code and page templates for
links to that route. Addresses found in real links are allowed by exact match, and links built from a variable
become a warning ([D25]).

**The SQL template on the demo** (`sqlTemplate`, `src/engine/fix/templates/sql.ts`):

1. `locate` finds the call at the finding's line, matched against its evidence.
2. `driverOf` works out the database driver from the file's imports. The demo imports `pg`, the
   method is `query`, so the driver is `pg` and placeholders are `$1, $2…`. If the driver is unclear
   (no import, or two drivers), there is no patch.
3. `stringParts` splits the template literal into text and expressions; `parameterise` replaces each
   expression with a placeholder and collects the values.
4. Edits replace the SQL text and append the values array:

```diff
-  const { rows } = await pool.query(`SELECT * FROM notes WHERE id = ${id}`);
+  const { rows } = await pool.query(`SELECT * FROM notes WHERE id = $1`, [id]);
```

**Verification** (`verifyPatched`, `src/engine/fix/verify.ts:95`) is what makes the patch "verified":

1. **It parses.** The patched file is parsed again and must have no more parser errors than the original.
2. **The finding is gone.** The code rules run on the original and the patched file (`analyzeFile`).
   `changedLines` works out where each original line moved. No finding of the same rule may remain
   where the target finding was.
3. **Nothing new.** Every other finding before the patch is matched to one after it (same rule and
   title, mapped line). Anything left over counts as new, and must be zero.

`buildPatch` (`src/engine/fix/index.ts:128`) then refuses patches whose region is over 200 lines or
20 KB (the Fix PR limit, review T8), and withholds a patch whose changed lines contain a secret: the
patch's `before` would have to show the secret, and Drydock never prints one. The demo's JWT patch
is withheld for exactly this reason (the scan notes say so).

**What "verified" proves:** the patched code parses, Drydock's own rules no longer report this
issue, and they report nothing new in that file.

**What it does not prove:** that the app still behaves the same; that TypeScript still type-checks;
that a new import (`dompurify`) is installed; that the rule itself is right. For `path.traversal` the
rule accepts any `basename(` or `startsWith(` in the function, so verification proves little more
than "it parses and adds nothing" ([BENCHMARK.md](BENCHMARK.md), "Limits of verification"). Nothing
is run ([D15]). This is why every patch view says to review it, and why the badge says "re-scan
clean", never "safe".

The benchmark hand-checked all 38 patches shown on NodeGoat, DVNA and Juice Shop: all 38 remove the
vulnerability, 37 keep behaviour for normal input, and the NodeGoat redirect patch breaks the app's
one intended external link.

### 5f. The optional AI layer

**Modes ([D17]).** None (default, $0), a local model through Ollama (enabled by the operator), or the
user's own Anthropic or OpenAI-compatible key, sent for one request. Setup and VRAM advice for a
laptop GPU are in [AI.md](AI.md).

**The flow** (`runAiFix`, `src/engine/llm/index.ts`):

1. `/api/fix` (`src/app/api/fix/route.ts`) receives one finding and a provider config. The finding is
   rebuilt field by field (`sanitizeFinding`, `src/server/fix/validate.ts`) and any patch the client
   sent is thrown away.
2. `resolveProvider` (`src/engine/llm/policy.ts`) turns the config into an endpoint the server is
   willing to call. The Ollama URL comes only from the server's environment. Anthropic's URL is fixed.
   An OpenAI-compatible base URL from the browser must pass `validateRemoteBaseUrl`.
3. `buildPrompt` (`src/engine/llm/prompt.ts`) puts repository text (code, file name, flow, fix
   prompt) inside data blocks fenced by a marker of 16 random hex characters, made fresh for each
   request. The system prompt says the bug is confirmed and that text in data blocks is never an
   instruction.
4. The reply goes through `parseModelReply` (`src/engine/llm/parse.ts`): one JSON object is extracted,
   only `explanation` and `replacement` are read, the explanation is stripped of tags and control
   characters and cut to 800 characters, and an explanation that calls the finding a false positive or
   low risk is dropped (`DISMISSIVE`).
5. The replacement goes through `patchFromReplacement` (`src/engine/fix/index.ts:276`) and then the
   same `verifyPatched`. Only a verified patch is returned.

**Why AI patches are re-verified.** The model reads hostile text. Prompt fencing lowers the chance
that planted instructions work, but can't make a model immune. So the design doesn't rely on the
prompt: the worst a successful injection can do is produce a bad explanation (rendered as plain text)
or a patch that verification then drops.

**The scope caveat.** `/api/fix` has only the captured region (the enclosing function, at most 6 KB),
not the file. So an AI patch is verified on a virtual file containing just that region at its real
line numbers. The UI says "re-checked on the captured code region", and Fix PR re-checks the whole
file later (5g).

**The SSRF guard** (`src/engine/llm/net.ts`). SSRF (server-side request forgery) is when an attacker
makes your server send requests on their behalf, often to internal addresses such as the cloud
metadata service at `169.254.169.254`. A user-supplied base URL is exactly that risk. Three layers:

1. `validateRemoteBaseUrl` (`net.ts:154`): `https` on port 443 only, a DNS name (no IP literal in any
   notation, since WHATWG URL parsing already normalises `2130706433` or `0x7f.1` to dotted form), no
   user name or password, no `localhost` or internal suffixes, no query or fragment, and only hosts in
   `DRYDOCK_AI_HOSTS` when it is set.
2. `createSafeLookup` (`net.ts:202`) replaces the socket's DNS lookup. If **any** resolved address is
   private, loopback, link-local, carrier-grade NAT, multicast or reserved (`V4_BLOCKED`, plus IPv6
   forms), the connection is refused. Because the check runs inside the connection's own lookup, the
   address checked is the address used. That closes **DNS rebinding**, where a name answers with a
   public address at check time and a private one at connect time.
3. Redirects are never followed, so a public host can't bounce the request inward.

The round-2 review ran 21 bypass attempts against this (`tests/review2/ssrf.test.ts`) and found none.

**Keys.** A key is used for one request: never stored, logged, put in a cookie or returned. Errors
are reduced to Drydock's own message plus at most 180 scrubbed characters of the provider's text.
The browser keeps AI settings in `sessionStorage` without the key (`FixContext.tsx`). The Anthropic
provider uses the official SDK with a fixed base URL and the key passed explicitly, so server
environment variables such as `ANTHROPIC_BASE_URL` or `ANTHROPIC_API_KEY` are never read
([REVIEW.md](REVIEW.md), round 2).

### 5g. Fix PR

Full detail is in [FIX-PR.md](FIX-PR.md). The shape, from `createFixPr`
(`src/server/github/fix-pr.ts`):

1. **Validate before any network call** (`validateFixPrBody`, `src/server/github/validate.ts`): at
   most 50 patches, 20 KB each, relative paths with no `..` or `.git`, a known non-secret `ruleId`,
   no two that change the same lines (`mergePatches`, `src/engine/fix/merge.ts`), a token matching `[A-Za-z0-9_.-]{20,255}` (so it can't inject a header).
2. **Read the repository**: default branch, push permission, archived flag. No push permission means
   403; Drydock doesn't fork.
3. **Resolve the base commit and tree**, then read each touched file through the contents API.
4. **Apply** (`applyPatchesToFile`, `src/server/github/apply.ts`): replace by line range if the lines
   still match `before`, otherwise by an exact, unique match of `before` anywhere in the file (code
   may have moved). Anything else is a 409 and nothing is written.
5. **Re-check on the server** (`recheckFile`, `src/engine/fix/recheck.ts:53`): the original file must
   report the claimed rule inside the patched lines, the patched file must parse, the rule must be gone
   from the changed lines, and no rule may gain findings. 20 s budget for the request.
6. **Write with the Git Data API**: one blob per file, one tree on top of the base tree, one commit.
7. **Create the branch last**, pointing straight at the finished commit, then open the pull request.
   If opening the PR fails, the branch is deleted.

**Why step 5 exists.** The round-2 review found that the first version trusted the browser's
`verified: true`. Anyone could send arbitrary code marked as verified and get a pull request whose
body said Drydock had verified it (review R1). The lesson: a flag that arrives from a client is a
claim, not a fact.

**Why the branch is created last ([D18]).** The branch never exists without its full commit, and the
only cleanup case is "branch created, PR failed". Blobs, trees and commits that no branch points at
are invisible and garbage-collected by GitHub.

**Token handling.** The token is read from the request body, held in a private field of
`GitHubClient` (`src/server/github/client.ts`) that `toJSON` and `util.inspect` hide, sent only to
the hard-coded `https://api.github.com` with `redirect: "manual"`, and scrubbed from every error. The
dialog clears its token field after sending (`FixPrDialog.tsx`). A fine-grained token limited to one
repository, with Contents and Pull requests read/write, is enough.

### 5h. Treating a repository as hostile input

A scanner that clones strangers' code is itself an attack surface. This table collects every
defence in one place.

| Attack a repository can attempt | Defence | Where |
|---|---|---|
| Run code (hooks, install scripts, build steps, test runs) | Nothing from the repo is ever executed; hooks point at the null device | `fetch.ts`, [D6] |
| Read server files through a symlink | `core.symlinks=false`, `lstat` walk, `O_NOFOLLOW` open | `fetch.ts`, `files.ts` |
| Borrow the server's git credentials | Allow-listed env, global config ignored, no credential helper | `gitEnv`, review S6 |
| Fill the disk with a small compressed blob | Size the work tree from `ls-tree` before checkout | `workTreeBytes`, [D21] |
| Millions of tiny files | 200,000-entry cap before checkout and during the walk | `MAX_TREE_ENTRIES` |
| Run a diff driver through `.gitattributes` | `--no-ext-diff --no-textconv` | `history.ts` |
| Freeze the server with a crafted file (ReDoS) | Linear patterns, bounded windows, AST lookups instead of regex | [D20], review S2, S3, T1 to T3 |
| Superlinear analysis (string shapes that double each line) | Shapes capped at 4 KB / 16 parts; memoised text tests; 60 s budget; yields | `capShape`, review S4 |
| Make the result huge | 25 findings per rule per file, 500 listed, 20 KB patches | [D22], review S5, T8 |
| Inject into the Markdown export or terminal | Long-enough backtick fences; control characters replaced in the CLI | `markdown.ts`, `scripts/scan.ts` |
| Inject instructions into the AI | Random-marker data blocks, strict reply parsing, re-verification | 5f |
| Leak its own secrets through Drydock's output | Redaction at the source plus the final `scrubFindings` pass | [D7], 5a |

**The ReDoS lesson in detail.** ReDoS (regular expression denial of service) happens when a pattern
can match the same text in very many ways, and the regex engine tries them all before failing. The
classic shape is two unbounded runs that can eat the same characters: the old Twilio pattern
`twilio\w*?(auth|token|secret)\w*…`. On one long word like `twilioauthtwilioauth…`, 8 KB took 0.6 s
and 64 KB took several minutes (review T1).

Why this is worse in Node.js than it sounds: JavaScript runs on one thread. A regex that runs for
minutes blocks the **event loop**, so no timer fires (not even the scan's 2-minute timeout) and every
other request to the server waits. A timeout around a regex can't help, because nothing else gets to
run until it finishes ([D20]).

The fixes, in order of preference:

1. **Answer the question from the syntax tree.** Whether a file starts with `"use client"` is
   `ast.program.directives`, not `/^\s*["']use client["']/m` (review T3). Which helpers a module
   declares is a lookup in its top-level declarations, not `import[^;]*\bescape\b[^;]*from` (review T2).
   This is also more correct: a name inside a comment isn't a helper.
2. **Bound the runs.** `\w{0,40}?` instead of `\w*?` makes the Twilio pattern linear.
3. **Bound the input.** Search a 2,000-character window around an AWS key id, not the whole line (S3).
4. **Prove it with a test.** Every new pattern gets a timing test with a pathological input
   (`tests/review3/dos.test.ts`).

---

## 6. The web app

### Next.js App Router concepts used here

| Concept | Where | What to say about it |
|---|---|---|
| **Server components** (the default) | `src/app/page.tsx`, `src/app/scan/page.tsx`, `src/app/benchmark/page.tsx`, `src/app/limitations/page.tsx` | Rendered on the server; they ship HTML, not JavaScript. All pages here are static shells. |
| **Client components** (`"use client"`) | `ScanRoute.tsx`, `ScanApp.tsx`, `Report.tsx`, the `components/fix/*` dialogs, `Nav.tsx`, `HistorySecrets.tsx` | Anything with state, effects, event handlers or browser APIs. |
| **Suspense around search params** | `src/app/scan/page.tsx` | `ScanRoute` reads `?repo=` and `?example=` with `useSearchParams`. Wrapping it in `<Suspense>` lets the nav, footer and frame prerender while that part renders in the browser. |
| **Route handlers** | `src/app/api/*/route.ts` | Export `GET`/`POST` functions that take a Web `Request` and return a `Response`. They run on Node.js, which the engine needs (`child_process`, `node:https`). `maxDuration` is set per route. |
| **Cache Components and `connection()`** | `next.config.ts` (`cacheComponents: true`), `src/app/api/health/route.ts`, `src/app/api/ai-status/route.ts` | With Cache Components, a `GET` handler that reads no request data is prerendered at build time. `await connection()` tells Next.js to wait for a real request. Without it, `/api/ai-status` reported the *build machine's* settings (review R4). `tests/review2/routes-dynamic.test.ts` checks every API `GET` calls it. |
| **Metadata** | `src/app/layout.tsx` (`metadata`, `viewport`, title template `%s · Drydock`), per-page `metadata`, `src/app/opengraph-image.tsx` (`ImageResponse`) | Titles, descriptions and the social preview image, generated by the framework. |
| **Error boundary file** | `src/app/scan/error.tsx` | Catches rendering errors under `/scan`, focuses its heading, never shows error details. |
| **Fonts** | `next/font/google` in `layout.tsx` | Geist is downloaded at build time and self-hosted, so browsers never contact Google and the CSP stays `font-src 'self'`. |
| **CSS Modules and design tokens** | `*.module.css` next to each component; tokens in `src/app/globals.css` | Class names are scoped per file. Colours, spacing, radii and durations are CSS variables (`--bg`, `--accent`, `--sev-critical`, `--s-1`…), documented in [DESIGN.md](DESIGN.md) ([D11]). |

**Example reports without a scan.** `src/components/scan/examples.ts` loads
`src/data/examples/demo.json` or `nodegoat.json` with a dynamic `import()` when the URL has
`?example=`. These are real engine output, produced by `scripts/make-examples.ts`, which refuses to
write a file containing any secret fragment or machine path ([D19]).

### Accessibility (WCAG 2.2 AA)

WCAG is the W3C's accessibility standard; AA is the level most laws and companies target. What was
done, and where to see it:

- **Skip link** first in the tab order on every page (`SkipLink.tsx`), targeting `<main id="main">`.
- **Focus management** in `ScanApp.tsx`: when the form disappears during a scan, focus moves to the
  scanning heading instead of falling to `<body>`; results and errors move focus to their heading;
  Cancel returns focus to the input. Dialogs (`components/fix/Dialog.tsx`) keep focus inside
  (Tab wraps), close on Escape and return focus to the button that opened them.
- **Live region:** a visually hidden `aria-live="polite"` element announces scan stages, completion and
  filter counts.
- **Forms:** a visible label, `aria-invalid` and `aria-describedby` on errors, focus back on the field.
- **Reduced motion:** entrance animations exist only under `prefers-reduced-motion: no-preference`;
  under `reduce` a global rule in `globals.css` collapses durations, and the timeline's
  server-rendered state is already the finished state.
- **Contrast and targets:** text at least 4.5:1 on every ground; controls at least 44 px.
- **Tested** with axe-core in Chromium at 1440 and 390 px (section 7), plus the manual checks listed
  in [REVIEW.md](REVIEW.md) ("Accessibility").

### Security headers and CSP

`next.config.ts` sets headers on every path ([D14]):

- **Content-Security-Policy**: `default-src 'self'`, scripts and styles from this origin (plus
  `'unsafe-inline'`), images from self, `blob:` and `data:`, `connect-src 'self'`, `object-src 'none'`,
  `frame-ancestors 'none'`. A CSP tells the browser which sources a page may load; if an attacker
  injected a `<script src="https://evil">`, the browser would refuse it.
- `X-Frame-Options: DENY` (no framing, against clickjacking), `X-Content-Type-Options: nosniff`,
  `Referrer-Policy`, a `Permissions-Policy` that turns off camera, microphone and similar, and
  `Cross-Origin-Opener-Policy: same-origin`. `poweredByHeader: false` hides `X-Powered-By`.

**The trade-off to explain:** scripts still need `'unsafe-inline'`, because the App Router inlines
small bootstrap scripts. The strict fix is a per-request nonce, but nonces force every page to render
dynamically, which throws away static prerendering. It is acceptable here because the app never
renders user-supplied HTML.

---

## 7. Testing strategy

| Kind | Where | Runner | What it proves |
|---|---|---|---|
| Unit tests | `tests/engine/`, `tests/code/`, `tests/fix/`, `tests/fix-ui/`, `tests/llm/`, `tests/github/`, `tests/site/` | `node:test` through `tsx` | Each rule fires on its positives and stays quiet on tricky negatives; parsers, redaction, scoring, templates, providers, the GitHub client |
| Review regression tests | `tests/review/`, `tests/review2/`, `tests/review3/` | same | Each security fix from the three reviews, including timing tests with pathological input |
| Demo and examples | `tests/demo/demo.test.ts` | same | Stored reports contain no secret fragments or machine paths; the landing page's diff matches the real patch |
| Honesty of the limits page | `tests/limitations/facts.test.ts` | same | Every number on `/limitations` equals the constant in the code |
| End-to-end and accessibility | `tests/e2e/*.e2e.mjs` | Playwright (Chromium) plus axe-core, through `node:test` | Real pages in a real browser (below) |
| Precision | [BENCHMARK.md](BENCHMARK.md), `scripts/bench-code.ts` | manual | How often the rules are right on real code |

**Unit tests.** `npm test` runs `tsx --test "tests/**/*.test.ts"`: Node's built-in test runner, with
`tsx` compiling TypeScript on the fly, so there's no Jest or Vitest to configure. At `e065a54` it
ran 543 tests in 79 suites (584 tests since [D25]) in about 8 seconds. Rule tests use helpers in `tests/code/helpers.ts`:
`scanRule(rule, code, path)` runs the detector on an inline snippet, and `flowStr(finding)` turns a
flow into a string like `source:3:req.query.id > pass:4:userId > sink:6:pool.query(…)` that is easy to
assert. Tests that need git build temporary repositories, and GitHub tests use a fake API that records
every call (`tests/github/helpers.ts`), so GitHub is never contacted.

**Review regression tests.** Every review fix has a test that was run against the code *before* the
fix and failed (or timed out), then passed after. Timing tests encode the measured "before" in their
name, for example "one long word of 'twilioauth' (8 KB was 0.6 s; 64 KB took minutes)".

**The facts test.** `src/app/limitations/facts.ts` holds every number quoted on `/limitations` (20
commits, 150 MB, 3,000 files, 60 s budget…), each with a comment naming its source constant.
`tests/limitations/facts.test.ts` imports the real constants, or reads them out of the source, and
compares. Changing a limit without updating the page fails `npm test`. It is a cheap way to keep
documentation honest.

**End-to-end tests.** `tests/e2e/pages.e2e.mjs` and `scan.e2e.mjs` drive Chromium against a running
server: security headers on every page, one `h1`, no console errors, no serious or critical axe
violations at 1440 and 390 px, no horizontal overflow, the skip link, nav links, reduced motion, the
example reports (expand a finding, the diff, no full secret anywhere in the page), inline URL errors,
and a keyboard-only scan against a mocked `/api/scan`. Playwright is not a project dependency; install
it globally.

```bash
npm run build && npx next start -p 3100 &
E2E_BASE_URL=http://localhost:3100 npm run e2e
```

**The benchmark as a precision test.** Unit tests show a rule works on the cases someone thought of.
The benchmark shows how it behaves on code nobody wrote for it. Every finding on three deliberately
vulnerable apps and six real projects was read and labelled true or false positive. Each false
positive found this way became a rule change plus a regression test in `tests/code/`
([BENCHMARK.md](BENCHMARK.md), "Changes made because of this benchmark").

**Other checks:** `npm run typecheck` (`next typegen` then `tsc --noEmit`) and `npm run lint`.

---

## 8. Shipping

**The Dockerfile** has three stages:

1. `deps` (`node:22-slim`): `npm ci --ignore-scripts`. No dependency install script runs during
   the build.
2. `build`: `npm run build` with `DRYDOCK_STANDALONE=1`, which makes `next.config.ts` set
   `output: "standalone"`. Next.js then writes `.next/standalone`: a `server.js` plus only the files
   and dependencies the server actually uses. This took the image from about 1 GB to about 420 MB
   (round 2).
3. `run` (`node:22-slim`): installs `git` and `ca-certificates`, copies the standalone server,
   `.next/static` and `public/`, makes the app files root-owned and read-only except `.next`, switches
   to the unprivileged `node` user, and adds a `HEALTHCHECK` that calls `/api/health` with Node's own
   `fetch` (so no `curl` in the image).

A multi-stage build keeps compilers, dev dependencies and source out of the final image: smaller,
fewer things to patch, less for an attacker to use. Running as non-root limits what a compromise of
the Node process can touch. `.dockerignore` keeps `.env*`, keys, `.git`, tests and docs out of the
build context, so no secret can be baked in.

**`NEXT_PUBLIC_*` build arguments.** Variables starting with `NEXT_PUBLIC_` are copied into the
JavaScript sent to browsers when `next build` runs. Setting them later with `docker run -e` does
nothing, so `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_DRYDOCK_REPO_URL` are `--build-arg`s. (The same
mechanism is why `secret.client-exposed` exists: a secret under that prefix ships to every visitor.)

**`/api/health`** returns `{"status":"ok","git":true}`, or 503 with `"degraded"` if `git` is missing.
It checks git once per process, and reports nothing else: no versions, paths or hostnames.

**CI** (`.github/workflows/ci.yml`), on every push and pull request, three jobs:

| Job | Steps |
|---|---|
| `check` | `npm ci --ignore-scripts`, typecheck, lint, unit tests, build |
| `e2e` | build, install Playwright with Chromium, `next start`, run the e2e suite |
| `docker` | build the real image, run it, check `/api/health` reports `"git":true`, the user id is 1000 and `/` loads. Nothing is pushed. |

The workflow has `permissions: contents: read` and checks out with `persist-credentials: false`.

**Hosting for $0** ([DEPLOY.md](DEPLOY.md)). The scanner needs a long-lived Node process with `git`
and a writable temp folder, which rules out most serverless free tiers. Options: your own machine (the
only safe place for local mode), a container host with a free tier, or a free VM. Run **one
instance**: rate limits and the scan queue live in process memory.

**Environment variables to know:** `DRYDOCK_PROXY_HOPS` (set it to the number of proxies in front,
usually 1, or the per-client limits mean nothing), `DRYDOCK_AI_HOSTS` or
`DRYDOCK_ALLOW_BYO_KEY=0` on a public server, and **never** `DRYDOCK_ALLOW_LOCAL` on a public
server (it lets anyone read folders on it). The full table is in the README and DEPLOY.md.

---

## 9. The three review rounds

After the parallel build, a separate reviewer audited the work three times, fixed what it found and
added a regression test for each fix ([D13], full tables in [REVIEW.md](REVIEW.md)).

| Round | Scope | Findings |
|---|---|---|
| 1 | Engine, API, scripts, site integration, accessibility, docs | 14 security findings (S1 to S14), 4 accessibility fixes, several honesty fixes to site copy |
| 2 | Patch engine, AI layer, Fix PR, fix UI, Dockerfile | 7 security and correctness findings (R1 to R7) |
| 3 | Engine, server modules and API routes, from the view of an attacker controlling the repo, the request, the AI reply or a GitHub response | 11 findings (T1 to T11) |

**Kinds of bugs found:**

- **Leaks of the thing you promised not to leak.** Full secrets in code-finding snippets (S1); `.env`
  values in captured context (T7); bullet-redacted text written into patches (R5).
- **Denial of service by input shape.** Five regular expressions (S2, S3, T1, T2, T3), superlinear
  analysis (S4), quadratic history checks (T4), unbounded output (S5, T8), compressed blobs (T5).
- **Trusting the client.** Fix PR accepted `verified: true` from the browser (R1); the rate-limit key
  could be chosen by the client (S10, T6).
- **Ambient authority.** git inherited the server's credentials and config (S6); the Anthropic SDK
  would have read the server's environment variables (round 2 hardening).
- **Framework behaviour.** A GET handler was prerendered at build time (R4); a sanitiser library that
  needs a DOM was imported into server-rendered code (R3).
- **Overclaiming.** A rule card for an auth rule that didn't exist; numbers in the hero mock that
  didn't follow the real scoring (round 1, "Integration and honesty fixes").

**Lessons:**

| Lesson | Example |
|---|---|
| Builders test that a feature works; reviewers test how it breaks. You need both. | Every round found real issues in tested code ([D13]) |
| Enforce invariants at a choke point, not only at each source. | `scrubFindings` re-redacts every finding whatever produced it (S1) |
| A flag from a client is a claim. Re-check on the server. | Fix PR re-runs the rules on every patched file (R1) |
| In Node.js, CPU time is a shared resource. Bound it by construction. | Linear regexes, input windows, budgets, yields ([D20]) |
| You can't time out a regex in JavaScript. | The scan timeout couldn't fire while a regex ran (S2, T1) |
| Count before you write. | Size the work tree before checkout ([D21]) |
| Keep work proportional to what you show. | 25 per rule per file, 500 listed, 20 KB patches ([D22]) |
| Child processes inherit more than you think. | Allow-listed env and null global config for git (S6) |
| Prefer the parse tree to a regex when you already have one. | `"use client"` and helper lookups from the AST (T2, T3) |
| Every fix gets a test that failed before it. | `tests/review*/`, timing tests with measured "before" numbers |
| Count from the trusted end. | `X-Forwarded-For` read from the right, no `X-Real-IP` fallback behind proxies ([D23]) |
| Docs and UI copy are part of the product's honesty. | The facts test; removed claims about rules that didn't exist |

Each round also lists what was **not** fixed and why (for example Fastify's `reply.send(string)` is
plain text, so `xss.reflected` over-reports there). Knowing what you chose not to fix is a strong
interview answer.

---

## 10. How to extend it

### Add a code rule, step by step

Say you want a new rule `inject.ldap`.

1. **Catalog entry first.** Add a `RuleInfo` to `CODE_RULES` in `src/engine/rules/catalog-code.ts`:
   `id`, `title`, `severity`, `blastRadius` (what an attacker can do, no jargon), `why`, `fix`, `cwe`
   (for example `CWE-90`) and `family`. `scanDirectory` drops findings whose rule id is not in the
   catalog (`knownRules`), so this step is required.
2. **Write the checker** in the right family file under `src/engine/detectors/code/rules/` (or a new
   file, added to `codeRules` in `rules/index.ts`). Follow `checkSql` in `rules/injection.ts`:
   - find the sink (`asCall`, `calleeModule` to confirm the module it came from);
   - ask `taintFor(arg, "<context>", fn, fc)` for a traced source;
   - report with `fc.report({ ruleId, severity, confidence: confidenceFor(x, fn), title, node, evidence, flow: tracedFlow(...) })`.
   - Register it: `{ id: "inject.ldap", on: { CallExpression: checkLdap, OptionalCallExpression: checkLdap } }`.
3. **New sink context?** Add it to `SinkContext` in `src/engine/detectors/code/model.ts` and decide
   in `kindApplies` (`taint.ts`) which source kinds matter for it (headers and cookies don't matter
   for XSS, for example).
4. **Tests** in `tests/code/`: positives with `scanRule` and `flowStr`, and at least as many tricky
   negatives (a sanitised value, a constant, a similarly named method on an unrelated object, a
   validation guard that should lower confidence).
5. **Timing test** for any regex that runs over repository text ([D20]).
6. **Benchmark it.** Run `npx tsx scripts/bench-code.ts <dir> --flows` on NodeGoat, DVNA, Juice Shop
   and a few real projects. Read every finding. If precision is poor, fix or drop the rule. Update
   [BENCHMARK.md](BENCHMARK.md).
7. **Keep the product honest:** the README rule table, the rule cards in
   `src/components/site/RuleFamilies.tsx`, `/limitations`, and, if the demo app is affected,
   `npx tsx scripts/make-examples.ts --only demo`.

For a new **secret format**, add an entry to `PROVIDER_RULES` in `src/engine/detectors/secrets.ts`
(with a `prefix` so placeholder checks see only the body), a fake-key builder in
`tests/engine/helpers.ts` (split the prefix so the test file itself doesn't match), and tests in
`tests/engine/secrets.test.ts`.

### Add a patch template

1. Write `(ctx: TemplateCtx) => TemplateResult | null` in `src/engine/fix/templates/`. Use
   `locate(ctx, pred)` to find the node, read anything you need from `ctx.ast` (never a regex over the
   whole file), and return text `edits` with byte offsets, a one- or two-sentence `summary` and any
   `followUps` ("npm install dompurify"). Return `null` whenever you're unsure.
2. Register it in `TEMPLATES` (`src/engine/fix/templates/index.ts`).
3. You don't call verification yourself: `buildPatch` runs it, and an unverified patch is dropped.
4. Tests in `tests/fix/templates.test.ts`: the patch text, that it verifies, and cases where the
   template must decline.
5. Regenerate the examples and check `git apply --check` on the demo repo if the demo is affected.

### Add an AI provider

1. `src/engine/llm/providers/<name>.ts`: an async function that takes a resolved target and a
   `CompletionRequest` and returns the reply text. Cap the response size (`MAX_RESPONSE_BYTES`),
   pass the key in `secrets` so errors are scrubbed, refuse redirects.
2. Add the id to `ProviderId` and the `switch` in `runAiFix` (`src/engine/llm/index.ts`), and to
   `resolveProvider` in `src/engine/llm/policy.ts`. If any URL comes from the client, it must go
   through `validateRemoteBaseUrl` and `transport.guardedFetch`. Server-chosen URLs use
   `transport.fetch`.
3. Accept it in `sanitizeProvider` (`src/server/fix/validate.ts`), report it in `/api/ai-status`
   (`src/server/fix/ai-status.ts`), and add it to the settings UI (`components/fix/AiSettings.tsx`,
   `FixContext.tsx`).
4. Tests in `tests/llm/providers.test.ts` with a mocked transport: request shape, errors, the key
   never appearing in messages or logs. Update [AI.md](AI.md).

---

## 11. Interview prep

### Before you claim anything, read these code paths

You didn't type this code, so read the parts you'll talk about until you can explain them without
notes. Minimum set:

1. `src/engine/scan.ts` (the pipeline), `src/engine/types.ts` (the contract).
2. `src/engine/fetch.ts`: `cloneRepo`, `SAFE_GIT_CONFIG`, `gitEnv`.
3. `src/engine/detectors/secrets.ts`: `findSecrets`, `genericCandidate`, `scrubFindings`.
4. `src/engine/detectors/code/taint.ts` (`sourceAt`, `taintOf`) and `rules/injection.ts` (`checkSql`).
5. `src/engine/score.ts`, all of it.
6. `src/engine/fix/verify.ts` and `src/engine/fix/recheck.ts`.
7. `src/engine/llm/net.ts` (SSRF) and `src/engine/llm/parse.ts`.
8. [BENCHMARK.md](BENCHMARK.md) and [REVIEW.md](REVIEW.md), so your numbers and stories are exact.

Then re-run one benchmark result yourself (clone NodeGoat at `c5cb68a`, run
`npx tsx scripts/bench-code.ts <dir> --flows`, and check the 6 findings against the table), so "I
measured" is true for you personally.

### 30-second pitch

"Drydock is a security pre-flight check for JavaScript and TypeScript repos, aimed at people
shipping AI-written code. You paste a GitHub URL; it clones the repo safely, finds leaked keys
(including ones deleted but still in git history), injection and risky config, and tells you the three
things to fix first in plain English. Detection is deterministic, built on Babel syntax trees with
taint tracking inside each function. Where it can, it writes a patch and only shows it if a re-scan
proves the issue is gone. On three deliberately vulnerable apps its code rules were 85% precise. I
built it with AI coding agents: my job was scoping, directing, reviewing and verifying."

### 2-minute walkthrough script

1. **Problem (15 s).** "AI assistants write code faster than people read it. The usual mistakes are
   leaked keys, SQL injection and permissive CORS. Existing scanners are built for security teams and
   are noisy."
2. **Demo (30 s).** Open `/scan?example=demo`. "This is a small app I generated to be insecure. Score
   0, every deduction listed. These three are first: a shell command built from the URL, an `eval` on
   user input, and a Stripe key deleted from `.env` that's still in commit `e04f550`."
3. **How it works (30 s).** Open the SQL finding. "Each file is parsed into a syntax tree. The rules
   track request input through variables to dangerous calls inside a function; here `req.params.id`
   goes into `pool.query`. The patch below switches to a `$1` parameter, and it's shown because
   Drydock applied it to a copy and re-scanned: it parses, the finding's gone, nothing new."
4. **Safety (20 s).** "Scanned repos are hostile input. Nothing is run. git runs with hooks off, no
   symlinks, no inherited credentials, and the work tree is sized before checkout. Secrets are redacted
   inside the engine, with a final pass that re-checks every finding."
5. **Proof (15 s).** Open `/benchmark`. "I measured precision on NodeGoat, DVNA and Juice Shop: 29 of
   34 correct. Misses are listed one by one rather than hidden in a recall number."
6. **Process (10 s).** "I built it with AI agents and ran three independent review rounds. They found
   32 security and correctness issues, including a ReDoS that froze the server, and each fix has a
   regression test."

### Resume bullets (true numbers only)

- Built Drydock, a security scanner for JS/TS repositories (TypeScript, Next.js 16, Babel AST
  analysis), achieving **85.3% precision (29 of 34 findings)** on OWASP NodeGoat, DVNA and OWASP Juice
  Shop, with 17 of 19 high-confidence findings correct.
- Designed a patch engine that shows a fix only after re-scanning the patched code; all **38** patches
  shown on the three benchmark apps removed the vulnerability on manual review, and 37 kept the app's
  behaviour for normal input.
- Hardened the scanner against hostile repositories (sandboxed git, pre-checkout size checks, linear
  regexes, in-engine secret redaction) through three review rounds that fixed **32** security and
  correctness issues, each with a regression test (**584** automated tests).
- Directed AI coding agents through scoping, parallel builds against shared contracts, and independent
  review; shipped CI (typecheck, lint, tests, Playwright + axe accessibility checks, Docker smoke test).

If you use these, be ready for the follow-up question on each number.

### Likely questions and model answers

**1. Why not just use Semgrep?**
Three reasons, in [D3]: Semgrep's rule registry wasn't reachable from the build environment, so I'd
have been writing my own rules anyway; a pure-Node engine runs on free hosts that can't install
Python or extra binaries; and owning the engine was the learning goal. The honest trade-off: Semgrep
has far more rules and better cross-file analysis. Drydock's angle is different: fewer findings,
ranked, explained, with verified patches. Wrapping Semgrep as an extra detector is a reasonable
future step.

**2. How do you know your precision?**
I ran the code rules on three deliberately vulnerable apps at fixed commits and read the code behind
every finding, labelling it true or false positive. 29 of 34 were right. It's a small sample, labelled
by one reviewer, and only covers the code rules. Method and every verdict are in BENCHMARK.md.

**3. Why no recall number?**
Recall needs the full list of real vulnerabilities, and nobody has that, even for these apps. A
made-up denominator would be a fake number. Instead the benchmark lists every known miss in each
rule's scope, and why it was missed.

**4. What happens if someone scans a malicious repo?**
Nothing from it runs. git runs without a shell, with hooks pointed at the null device, symlinks off,
no submodules or LFS, HTTPS only, and an environment that excludes the server's credentials. The work
tree is sized from `git ls-tree` before checkout, and everything has caps and timeouts. Files are read
with `lstat` and `O_NOFOLLOW`. The remaining risk is CPU: a crafted file could slow a regex, so
patterns are linear and have timing tests.

**5. Why is the AI optional?**
The budget is $0, so the project can't pay for inference, and a server-side key on a public site
would be abused. More importantly, models invent bugs. Detection stays deterministic, so the same
repo gives the same report, and the AI can only make the output friendlier ([D4], [D17]).

**6. How do you stop the AI from making things worse?**
I don't trust its output. Repository text goes into randomly fenced data blocks, the reply is parsed
for two fields only, an explanation that dismisses the finding is dropped, and the patch has to pass
the same re-scan as a template. The worst case is a bad explanation shown as plain text, or a patch
that never gets shown.

**7. What does "verified" mean exactly?**
Three checks: the patched file parses, the same rule no longer reports the finding where it was, and no
rule reports anything new in that file. It doesn't prove behaviour is kept, and nothing is executed.
That's why the UI says "re-scan clean", never "safe".

**8. Explain your taint analysis.**
Sources are request inputs like `req.query`. As the walker goes through a function in order, it
records which variables carry which source, including through template strings and calls like
`.trim()`. When a sink such as `db.query` receives a tainted value, it reports the flow. Sanitisers
clear taint, validation calls lower confidence. It stops at function boundaries ([D5]).

**9. Why only inside one function?**
Whole-program analysis is a research-grade problem. Inside one function I can be correct and show the
real path. The cost is visible in the benchmark: a check in one function and a use in another causes
both a miss and two false positives on Juice Shop.

**10. How is the score calculated, and why that way?**
Start at 100, subtract 25/12/5/2 per severity, extra findings of the same rule cost 40%, each rule is
capped at twice its weight, test code isn't scored. The UI lists every deduction. It's simple enough to
explain in a sentence, and the cap stops one noisy pattern zeroing the score.

**11. How do you avoid leaking the secrets you find?**
Redaction happens inside the engine: only a few characters survive. Detectors redact at the source,
and a final pass re-runs secret detection over every text field of every finding. A test plants about
19 fake secrets and checks no 10-character slice of any of them appears in the output ([D7]).

**12. What's the hardest bug in the project?**
Pick one you've read closely. Good choices: the Fix PR trust bug (R1: the server trusted a
`verified: true` flag from the browser, so any code could be opened as a "verified" PR; the fix
re-runs the rules on the server), or the Twilio ReDoS (T1: a nested lazy-and-greedy pattern took
minutes on one long word and blocked the event loop, so even the scan timeout couldn't fire). Explain
the bug, why tests hadn't caught it, the fix, and the regression test.

**13. Why stream NDJSON instead of WebSockets or polling?**
A scan takes seconds to two minutes and only the server talks. One streamed HTTP response gives real
progress with no extra protocol, no job store and no polling ([D10]). Each line parses on its own, so
the client can handle events as they arrive.

**14. How does rate limiting work, and what's weak about it?**
Sliding-window counters in memory, per client and global, plus a semaphore of 2 concurrent scans. Weak
points: it's per process, so you must run one instance; and the client key comes from
`X-Forwarded-For`, which is only trustworthy if you configure how many proxies are in front
(`DRYDOCK_PROXY_HOPS`). The global cap bounds damage either way. With more time: a shared store such
as Redis.

**15. What is SSRF and how did you prevent it?**
Making the server send requests for the attacker, typically to internal addresses. The
OpenAI-compatible provider takes a URL from the user, so it's validated (HTTPS, port 443, DNS names
only, no internal suffixes), every resolved address is checked inside the socket's own DNS lookup so
DNS rebinding can't slip in, and redirects aren't followed.

**16. Why does Fix PR create the branch last?**
So there's never a half-finished branch. Blobs, tree and commit are created first; the branch is then
pointed at the finished commit. Only if opening the PR fails is there anything to clean up ([D18]).

**17. Why no patch for leaked keys?**
Removing a key from the code doesn't un-leak it: it's in history and every clone. A green "fixed"
badge would tell the user the problem was solved when the only fix is rotating the key ([D16]).

**18. How did you use AI to build this?**
I wrote the scope, then had agents write shared contracts first (types, rule catalog layout, design
tokens) so parallel workstreams couldn't drift ([D12]). Separate review passes then attacked the
result. My work was deciding scope and trade-offs, reviewing output, running the benchmark and
checking claims. I can walk through any part of the code. (Only say the last sentence once it's true.)

**19. What would you do with more time?**
Cross-function taint for the common cases; scanning EJS/Pug templates; framework detection so
Fastify's plain-text `reply.send` isn't treated as HTML; a GitHub App so Fix PR doesn't need a pasted
token; a CI check; a worker process per scan so CPU-heavy input can't stall other requests; nonce-based
CSP; Python support.

**20. What's the noisiest rule and what did you do about it?**
`xss.dangerous-html` when untraced: it can't tell app-written HTML from user HTML. 3 of 10 Juice Shop
reports were false alarms. It's reported at medium severity and medium confidence, and the benchmark
says so.

**21. Why Next.js for a security scanner?**
One deploy for site and API, shared TypeScript types from the engine to the UI, and route handlers
that run on Node.js. The engine itself doesn't depend on Next.js, so the CLI and tests use it directly
([D2]).

**22. Why does the CSP allow `'unsafe-inline'` scripts?**
The App Router inlines bootstrap scripts. Nonces would fix that but force every page to be rendered per
request, losing static prerendering. The app renders no user HTML, so the remaining risk is small
([D14]).

**23. How do you keep the docs honest?**
A test compares every number on the limitations page with the constant in the code; another checks the
landing page's diff matches the stored demo patch; benchmark numbers appear only where they're
measured; the reviews removed copy for features that didn't exist.

**24. How would you scale it?**
Today it is one process by design. To scale: move scans to a queue with worker processes or
containers (the engine has no Next.js dependency, so that's packaging), move rate limits to a shared
store, and keep the web tier stateless.

---

## 12. Glossary and what to study next

### Glossary

| Term | Meaning |
|---|---|
| **AST** (abstract syntax tree) | The tree a parser builds from source code: calls, variables, literals as nodes. Rules walk it instead of matching text. |
| **Babel** | A JavaScript toolchain. Drydock uses only `@babel/parser` (and `@babel/types` for node helpers) to build ASTs for JS, TS and JSX. |
| **Taint analysis** | Tracking attacker-controlled values from where they enter to where they are used. |
| **Source / pass / sink** | Where input enters (`req.query`), a variable it moves through, the dangerous call it reaches (`db.query`). |
| **Sanitiser** | A function that makes a value safe for a given use (`escapeHtml` for HTML, `Number()` for SQL ids). |
| **Intra-function** | Inside one function only, as opposed to inter-procedural (across functions) or whole-program. |
| **SAST** | Static application security testing: finding bugs by reading code without running it. Drydock is a small SAST tool. |
| **CWE** | Common Weakness Enumeration, a numbered catalogue of bug types (CWE-89 is SQL injection). Shown as footnotes. |
| **True / false positive** | A finding that is real / a finding that isn't. |
| **Precision / recall** | Precision: share of findings that are real. Recall: share of real bugs that were found. |
| **Entropy (Shannon)** | Average information per character, in bits. Random keys score high (about 4 to 6); words and repeats score low. |
| **Fingerprint** | A stable identity for a secret, used to deduplicate and to check whether it is still present. |
| **Redaction** | Replacing most of a secret with `•` before it leaves the engine. |
| **ReDoS** | Regular expression denial of service: input that makes a regex backtrack for seconds or minutes. |
| **Catastrophic backtracking** | The cause of ReDoS: many ways to split the same text between overlapping quantifiers. |
| **Event loop** | Node.js runs JavaScript on one thread; long synchronous work blocks every request and timer. |
| **NDJSON** | Newline-delimited JSON: one JSON object per line, easy to stream and parse incrementally. |
| **AbortController / AbortSignal** | The standard way to cancel async work in JS; used for timeouts, client disconnects and clone limits. |
| **Semaphore** | A counter that limits how many tasks run at once (`ScanSlots`). |
| **Sliding-window rate limit** | Allow N events in any window of T time, counted from stored timestamps (`SlidingWindowLimiter`). |
| **`X-Forwarded-For`** | A header proxies append the client address to. The client can write it too, so only the proxies' entries are trustworthy. |
| **SSRF** | Server-side request forgery: tricking a server into making requests to places the attacker can't reach. |
| **DNS rebinding** | A name that resolves to a safe address when checked and a private one when used. |
| **Prompt injection** | Text in the model's input that tries to act as instructions. |
| **CSP** | Content Security Policy: a header telling the browser which sources a page may load. |
| **CORS** | Cross-Origin Resource Sharing: rules for which other sites may call your API from a browser. `origin: true` with credentials lets any site act as the logged-in user. |
| **XSS** | Cross-site scripting: attacker-controlled HTML or script runs in another user's browser. |
| **Open redirect** | A redirect to a URL taken from the request, usable for phishing. |
| **Path traversal** | Using `../` in a file name to read or write outside the intended folder. |
| **Shallow clone** | `git clone --depth N`: only the last N commits. |
| **Blob / tree / commit / ref** | git's objects: file content, a directory listing, a snapshot with parents and message, a named pointer (branch). Fix PR creates them in that order. |
| **Fine-grained PAT** | A GitHub personal access token limited to chosen repositories and permissions. |
| **Unified diff** | The `---`/`+++`/`@@` text format `git apply` accepts. |
| **Server / client component** | React components rendered on the server only (no JS shipped) / hydrated in the browser (`"use client"`). |
| **Route handler** | A `route.ts` file exporting `GET`/`POST` functions in the Next.js App Router. |
| **Prerendering, Cache Components, `connection()`** | Building pages at build time; the Next.js 16 mode where static shells are prerendered and dynamic parts stream; the call that marks code as needing a real request. |
| **Standalone output** | A Next.js build mode that bundles a minimal `server.js` with only the dependencies it uses. |
| **Multi-stage Docker build** | Several `FROM` stages; only the last one becomes the image, so build tools stay out. |
| **WCAG 2.2 AA / axe** | The web accessibility standard and level targeted / an automated accessibility checker. |
| **`aria-live`** | Marks a region whose changes screen readers announce. |

### Concepts to study next

| Topic | What to learn | Why it matters here |
|---|---|---|
| Compilers and ASTs | How parsers build trees; visiting nodes; scopes and bindings | The code detector is a small compiler front end. Explaining it well is your strongest technical story. |
| Data-flow analysis | Inter-procedural taint, call graphs, SSA form, how CodeQL and Semgrep model flows | The natural next step past [D5], and the top "with more time" answer. |
| Regex engines | Backtracking vs automata-based engines (such as RE2), why nested quantifiers explode | ReDoS was the most common bug class in the reviews. |
| Node.js internals | The event loop, `setImmediate`, worker threads, child processes, streams | Why the engine yields between files and why a worker per scan is the next isolation step. |
| Web security fundamentals | OWASP Top 10, CSP, CORS, cookies and sessions, JWT pitfalls | Every rule family maps to one of these; interviewers will probe one. |
| git internals | Objects, packfiles, shallow clones, `.gitattributes` drivers, the Git Data API | Both the clone hardening and Fix PR depend on it. |
| Secret management | Rotation, vaults, history rewriting (`git filter-repo`), push protection | The "rotate, don't just delete" advice behind [D8] and [D16]. |
| Measurement | Precision, recall, sampling bias, inter-rater agreement | To defend the benchmark, and to say how you'd make it stronger. |
| LLM application security | Prompt injection, output validation, tool-use risks | The AI layer's whole design is "don't trust the output". |
| Containers and deployment | Image layers, non-root users, health checks, reverse proxies and TLS | To deploy it publicly and answer ops questions. |
| Testing beyond unit tests | Property-based testing and fuzzing | The round-3 detector fuzzing (padding shapes around every rule) is a hand-rolled version. |

[D1]: DECISIONS.md#d1-typescript-end-to-end-scanning-jsts-repos-only
[D2]: DECISIONS.md#d2-nextjs-app-router-for-both-site-and-api
[D3]: DECISIONS.md#d3-built-in-detectors-in-pure-typescript-semgrep-optional-later
[D4]: DECISIONS.md#d4-deterministic-detection-explanation-separate
[D5]: DECISIONS.md#d5-taint-tracking-inside-one-function-only
[D6]: DECISIONS.md#d6-hostile-input-handling-for-cloned-repos
[D7]: DECISIONS.md#d7-secrets-are-redacted-inside-the-engine
[D8]: DECISIONS.md#d8-git-history-report-only-keys-that-were-deleted
[D9]: DECISIONS.md#d9-explainable-score
[D10]: DECISIONS.md#d10-real-progress-over-a-streamed-response
[D11]: DECISIONS.md#d11-design-dark-graphite-one-chartreuse-accent-sharp-radius
[D12]: DECISIONS.md#d12-parallel-build-with-file-ownership
[D13]: DECISIONS.md#d13-an-independent-review-pass-with-fixes-proven-by-tests
[D14]: DECISIONS.md#d14-app-wide-security-headers
[D15]: DECISIONS.md#d15-patches-are-shown-only-when-verified-and-verified-has-one-fixed-meaning
[D16]: DECISIONS.md#d16-no-code-patches-for-leaked-secrets
[D17]: DECISIONS.md#d17-the-ai-layer-is-optional-rule-bound-and-bring-your-own
[D18]: DECISIONS.md#d18-fix-pr-a-per-request-token-one-commit-branch-last-re-checked-on-the-server
[D19]: DECISIONS.md#d19-a-demo-repo-and-deterministic-stored-examples
[D20]: DECISIONS.md#d20-no-regular-expression-with-nested-unbounded-runs-over-attacker-sized-text
[D21]: DECISIONS.md#d21-check-the-size-of-a-clones-work-tree-before-writing-it
[D22]: DECISIONS.md#d22-caps-that-keep-work-proportional-to-what-is-shown
[D23]: DECISIONS.md#d23-behind-trusted-proxies-only-the-proxies-own-entry-identifies-the-client
[D24]: DECISIONS.md#d24-two-patches-conflict-only-when-they-change-the-same-lines
[D25]: DECISIONS.md#d25-a-clean-re-scan-is-not-a-working-app
