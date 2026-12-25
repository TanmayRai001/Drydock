<div align="center">

# Drydock

**A security pre-flight check for JavaScript and TypeScript projects**

[![CI](https://github.com/definitelynot-tanmay/Drydock/actions/workflows/ci.yml/badge.svg)](https://github.com/definitelynot-tanmay/Drydock/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
<img src="https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js">
<img src="https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">

[**Try it online**](https://drydock-six.vercel.app) · [Walkthrough](docs/WALKTHROUGH.md) · [Demo video](docs/demo/drydock-demo.mp4) · [Benchmark](docs/BENCHMARK.md)

</div>

A zero-config security pre-flight check for JavaScript and TypeScript repositories. Paste a public
GitHub URL (or point the CLI at a folder) and Drydock reports leaked keys, injection, unsafe
rendering and risky configuration, explains each finding in plain English, and tells you which
three to fix first. Where a rule has a fix template, it also shows a **patch**: a diff that
Drydock applied to a copy of the file and re-scanned before showing it. You can download the
patches, or open them as a pull request on a repository you can push to.

It is built for code written quickly, often with an AI assistant, by people who are about to ship
it. Detection is deterministic: the same repository gets the same report every time, and the code
is read, never run.

**Try it online:** <https://drydock-six.vercel.app>

**How it works, explained for learners:** [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) walks through every part of the project, end to end.

![Example report for the demo app, with re-scanned fixes](docs/screenshots/scan-example-1440.png)

**Demo video (74 s, no sound, captioned):** [docs/demo/drydock-demo.mp4](docs/demo/drydock-demo.mp4).
It walks through the landing page, the demo report, a patch, a secret found in git history, a
live scan of OWASP NodeGoat and the benchmark. `scripts/record-demo.cjs` re-records it.

More screenshots: [a fix as a diff](docs/screenshots/fix-diff-1440.png) ([phone](docs/screenshots/fix-diff-390.png)),
[landing page](docs/screenshots/landing-1440.png) ([phone](docs/screenshots/landing-390.png)),
[example report on a phone](docs/screenshots/scan-example-390.png),
[benchmark page](docs/screenshots/benchmark-1440.png).

Try it without scanning anything: `/scan?example=demo` shows the stored report for a small app built
to be insecure ([docs/DEMO.md](docs/DEMO.md)), and `/scan?example=nodegoat` the one for OWASP NodeGoat.

## Features

- **Deterministic findings** with a plain-English explanation, the traced flow, a score and the three
  fixes to do first.
- **Re-scanned patches** for injection, command execution, `eval`, path traversal, open redirects,
  unsafe HTML and CORS. A patch is shown only if the patched file still parses, the same rule no
  longer fires there, and no new finding appears. Leaked keys get no code patch: the report tells you
  to rotate them. Each patch has a red/green diff (split or unified), a `.patch` download that
  `git apply` accepts, and a combined download for all of them.
- **A fix prompt for every finding**, ready to paste into your own AI coding tool.
- **Fix PR** ([docs/FIX-PR.md](docs/FIX-PR.md)): open the selected patches as one pull request,
  with a GitHub token you paste in for that request. The server re-checks every patch on the whole
  file before committing.
- **Optional AI** ([docs/AI.md](docs/AI.md)): a local model through Ollama, or your own Anthropic or
  OpenAI-compatible key, rewrites the explanation and drafts a patch. The rules still decide what is a
  bug, and an AI patch is shown only if Drydock's re-scan verifies it. Off by default.

## What it checks

| Family | Rules |
|---|---|
| Secrets | `secret.hardcoded` (Stripe, AWS, GitHub, OpenAI, Anthropic, Slack, SendGrid, Twilio, Mailgun, npm, Google, Supabase service_role, database URLs with passwords, private keys, and high-entropy values assigned to secret-looking names), `secret.env-committed`, `secret.client-exposed` (server secrets in `NEXT_PUBLIC_*`, `VITE_*`, `REACT_APP_*` and similar browser-exposed variables) |
| Git history | `secret.history`: keys in the last 20 commits that were deleted later but are still readable |
| Injection | `inject.sql`, `inject.nosql`, `inject.command`, `inject.code` |
| Rendering and paths | `xss.reflected`, `xss.dangerous-html`, `redirect.open`, `path.traversal` |
| Auth and crypto | `auth.jwt` (hardcoded or fallback signing secrets, `decode` without `verify`), `crypto.weak-password-hash` |
| Configuration | `config.cors`, `config.insecure-session` |

The full rule text (what could happen, why it is unsafe, how to fix it) lives in
`src/engine/rules/catalog-*.ts`.

## How a scan works

1. **Validate.** One parser (`src/engine/github-url.ts`) accepts only `https://github.com/<owner>/<repo>` shapes.
2. **Clone.** A shallow single-branch clone (`--depth 20`, submodules not fetched, LFS files not
   downloaded, hooks disabled, symlinks off) into a temporary folder, with a time limit and a size cap. The folder is deleted when the scan ends.
3. **Read files.** JS/TS source plus small config files, skipping dependencies and build output.
   Symlinks are never followed.
4. **Secrets.** Provider-specific patterns plus an entropy check for generic secrets.
5. **Git history.** `git log -p` over recent commits, reporting keys that are no longer in the current code.
6. **Code rules.** Each file is parsed with Babel and walked once. Request input is traced to dangerous
   calls inside one function (a "flow"), and the flow is shown in the report.
7. **Score.** Start at 100 and subtract per rule: critical 25, high 12, medium 5, low 2. Repeats of a rule
   cost 40% each, a rule can cost at most 2x its weight, and findings in test code are shown but not
   scored. Grades: A 90+, B 75+, C 60+, D 40+, F below. Every deduction is listed in the report.

The web app streams real progress from these stages to the browser as NDJSON.

## Quick start

Requires Node.js 20.9 or later and `git` on the PATH.

```bash
npm install
npm run dev      # http://localhost:3000
npm test         # unit and regression tests (node:test via tsx)
npm run typecheck  # next typegen, then tsc --noEmit
npm run lint
```

CI (`.github/workflows/ci.yml`) runs the typecheck, lint, tests and `npm run build` on every push and
pull request, runs the end-to-end and accessibility suite against a production server, and builds and
smoke-tests the Docker image (nothing is pushed).

Production build:

```bash
npm run build
npm start
```

End-to-end tests (`tests/e2e/`) drive Chromium through Playwright against a running server: every
page's security headers, one `h1`, console errors and axe-core (no serious or critical violations,
report fully expanded included), phone-width overflow, skip link, nav links, reduced motion, the
example reports (expand a finding, the diff, no full secret anywhere in the page), inline
URL validation and a keyboard-only scan against a mocked `/api/scan`. They build and start nothing,
and need Playwright with Chromium installed on the machine (it is not a project dependency):

```bash
npm run build && npx next start -p 3100 &
E2E_BASE_URL=http://localhost:3100 npm run e2e   # default URL: http://localhost:3000
```

Use `localhost`, not `127.0.0.1`: the dev server refuses cross-origin requests from another host name.

## CLI

```bash
npm run scan -- https://github.com/OWASP/NodeGoat
npm run scan -- ./path/to/your/app
npm run scan -- ~/code/my-app --json > report.json
```

Options: `--json` (print the full result), `--depth N` (commits of history to read, default 20),
`--max-files N`. The CLI can always scan local folders, because it runs on your own machine.

## Local mode in the web app

```bash
DRYDOCK_ALLOW_LOCAL=1 npm run dev
```

Then type an absolute folder path (for example `/home/you/code/my-app`) into the scan form. The folder
is scanned in place and nothing is uploaded anywhere. Local paths are never accepted from the address
bar, so a link cannot start a local scan.

**Never set `DRYDOCK_ALLOW_LOCAL` on a public deployment.** It lets anyone who can reach the server
read the files of any folder the server can read.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `DRYDOCK_ALLOW_LOCAL` | unset | Set to `1` to allow absolute folder paths in the web app and API. Local use only. |
| `DRYDOCK_PROXY_HOPS` | `0` | Number of trusted proxies that append to `X-Forwarded-For`. With `0`, the left-most address is used, which is only trustworthy if your edge proxy replaces the header. |
| `DRYDOCK_CLIENT_IP_HEADER` | unset | A header your outermost proxy always overwrites with the visitor's address (for example `cf-connecting-ip`). When set, rate limits use only this header. |
| `DRYDOCK_ENABLE_OLLAMA` | unset | Set to `1` to allow the local Ollama AI provider. |
| `DRYDOCK_OLLAMA_URL` | `http://127.0.0.1:11434` | Where Ollama listens (server-side only). |
| `DRYDOCK_OLLAMA_MODEL` | unset | Ollama model used when the browser doesn't pick one. |
| `DRYDOCK_OLLAMA_TIMEOUT_MS` | `90000` | Per-request timeout for Ollama. |
| `DRYDOCK_OLLAMA_NUM_CTX` | `8192` | Context window requested from Ollama. |
| `DRYDOCK_ALLOW_BYO_KEY` | on | Set to `0` to turn off the bring-your-own-key AI providers. |
| `DRYDOCK_AI_HOSTS` | any public host | Comma-separated allow-list of OpenAI-compatible hosts. Recommended on a public deployment. |
| `DRYDOCK_AI_TIMEOUT_MS` | `90000` | Per-request timeout for remote AI providers. |
| `DRYDOCK_STANDALONE` | unset | Build time only: `1` builds Next.js standalone output (the Dockerfile sets it). |
| `NEXT_PUBLIC_SITE_URL` | unset | Absolute site URL used for Open Graph metadata. Build time only (compiled into the pages). |
| `NEXT_PUBLIC_DRYDOCK_REPO_URL` | unset | Your public repository, `https://github.com/<owner>/<repo>`, used for the site's GitHub links. Any other value counts as unset, and then the GitHub links are left out. Build time only. |

Details: [docs/AI.md](docs/AI.md) for the AI variables, [docs/DEPLOY.md](docs/DEPLOY.md) for hosting
(including the Dockerfile). The server holds no API keys, databases or accounts: AI keys and GitHub
tokens are sent by the browser for one request and never stored.

## Scanner security model

A hosted scanner clones strangers' repositories, so it treats every repository as hostile input.

- **Nothing from the repository runs.** No `npm install`, no build, no tests. Files are parsed, not executed.
- **Git is locked down.** Hooks point at an empty path, `core.symlinks=false`, no submodule recursion, no LFS
  smudge, a single branch and no tags, `protocol.allow=never` except HTTPS, no credential helper, no extra headers, the user's global
  git config is ignored (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`), and git runs with an
  allow-listed environment so host tokens are never passed to it. `git log` uses `--no-ext-diff
  --no-textconv`. The URL is always passed after `--`.
- **Limits everywhere.** Clone time and on-disk size caps, file count and byte caps, a per-file size cap,
  a time budget for the code rules, a cap of 25 findings per rule per file and 500 listed findings per
  scan (the score still counts all of them), and an overall 2-minute scan timeout.
- **Files are read safely.** `lstat` plus `O_NOFOLLOW`, so a symlink in the repository cannot point the
  scanner at server files.
- **Secrets are redacted inside the engine.** Only the first few characters of a secret survive
  (`sk_l••••••••`), in titles, evidence, code snippets, flow steps and commit messages. A final pass over
  every finding re-runs secret detection and removes any value found anywhere in the scanned files before
  results leave the engine. Reports, downloads and Markdown exports never contain full keys.
- **The API is small and strict.** JSON only, a 2 KB body cap, cross-site browser requests rejected, per-client
  and global rate limits, two concurrent scans with a short queue, and error messages that never
  include paths or stack traces.
- **The site sends security headers**: a Content-Security-Policy, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, a strict referrer policy and `Cross-Origin-Opener-Policy`.
- **The engine never ships to the browser.** Only the rule text and types are shared with client code.

See `docs/REVIEW.md` for the security review and the issues it fixed.

## Benchmark

The code rules were measured on three deliberately vulnerable apps (OWASP NodeGoat, DVNA, OWASP Juice
Shop) and six real open-source projects, with every finding read by hand:

- **85.3% precision** on vulnerable-app code (29 of 34 findings correct).
- High-confidence findings: 17 of 19 correct. Medium-confidence: 12 of 15.
- Real projects: 6 scored findings, 5 accurate, 1 false alarm.

Known misses are listed one by one rather than summarised as a recall number. Full method and results:
[`docs/BENCHMARK.md`](docs/BENCHMARK.md), also published on the site at `/benchmark`.

## Limitations

- JavaScript and TypeScript only. Templates (EJS, Pug, Handlebars, Angular HTML) are not scanned.
- Taint is tracked inside one function. A value checked in one function and used in another is not understood.
- Some rules depend on names (password-like variables, database-like receivers).
- SSRF, XXE, missing access control, CSRF, prototype pollution and template injection are not checked.
- Hosted scans support public GitHub repositories only, up to the size and time limits above.
- Secret detection is pattern based. A key in an unusual format can be missed, and a random-looking
  test value can be reported (it is marked "needs review").
- A clean report means these rules found nothing. It is not a security audit.
- "Re-scan clean" means Drydock's own rules re-checked the patched code statically. It does not prove
  the patch keeps the app's behaviour, and nothing is run. AI patches are checked on the captured code
  region only (Fix PR re-checks the whole file). Review and test every patch before merging.

The full list, with every size and time cap, is on the site at `/limitations`
(`src/app/limitations/`; its numbers are checked against the code by `tests/limitations/`).

## Roadmap

Built:

- **Patches**, shown only if a re-scan of the patched code comes back clean.
- **Fix PR**: open re-scanned patches as a pull request on repositories you can push to.
- **Optional AI** explanations and patches through a local model or your own key. Rules still decide
  what is a bug.

Next (not built yet):

- **Python support.**
- **A GitHub App**, so Fix PR works without pasting a token.
- **A CI check** that runs Drydock on every pull request.

## Project structure

```
src/
  app/                 Next.js App Router: landing page, /scan, /benchmark, /limitations and the API routes
                       (/api/scan, /api/fix, /api/fix-pr, /api/ai-status, /api/health)
  components/site/     Landing page sections, Nav, Footer, Button
  components/scan/     Scan form, progress, report, Markdown export
  components/fix/      Diff view, re-scan badge, patch downloads, AI settings, Fix PR dialog
  engine/              The scanner (server only)
    github-url.ts      The single GitHub URL parser
    fetch.ts           Safe clone and local-folder access
    files.ts           File collection with size and count limits
    detectors/         secrets.ts, history.ts, code.ts and code/ (AST rules and taint)
    rules/             Rule catalog: titles, explanations, fixes, CWE references
    score.ts, scan.ts  Scoring and the scan pipeline
    fix/               Patch engine: templates, verification, server re-check, fix prompts
    llm/               Optional AI layer: providers, SSRF-safe transport, prompt and reply parsing
  server/scan/         /api/scan helpers: body parsing, rate limits, target validation, protocol
  server/fix/          /api/fix request validation and protocol
  server/github/       Fix PR: GitHub client, validation, patch application, PR text
  data/examples/       Stored example reports (demo app, OWASP NodeGoat)
scripts/
  scan.ts              CLI
  bench-code.ts        Benchmark runner for the code rules
  make-demo-repo.ts    Writes the insecure demo app
  make-examples.ts     Rebuilds the stored example reports
  record-demo.cjs      Records the demo video
tests/                 engine/, code/, fix/, fix-ui/, llm/, github/, demo/, review/, review2/
                       and more (`npm test`); e2e/ (Playwright, `npm run e2e`)
docs/                  SCOPE.md, DECISIONS.md, DESIGN.md, BENCHMARK.md, REVIEW.md, AI.md, FIX-PR.md,
                       DEPLOY.md, DEMO.md, WALKTHROUGH.md, screenshots/, demo/ (video)
```

## License

MIT. See [LICENSE](LICENSE).
