# Shipcheck

A zero-config security pre-flight check for JavaScript and TypeScript repositories. Paste a public
GitHub URL (or point the CLI at a folder) and Shipcheck reports leaked keys, injection, unsafe
rendering and risky configuration, explains each finding in plain English, and tells you which
three to fix first.

It is built for code written quickly, often with an AI assistant, by people who are about to ship
it. Detection is deterministic: the same repository gets the same report every time, and the code
is read, never run.

![Example report for OWASP NodeGoat](docs/screenshots/scan-example-1440.png)

More screenshots: [landing page](docs/screenshots/landing-1440.png) ([phone](docs/screenshots/landing-390.png)),
[example report on a phone](docs/screenshots/scan-example-390.png),
[benchmark page](docs/screenshots/benchmark-1440.png).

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
```

Production build:

```bash
npm run build
npm start
```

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
SHIPCHECK_ALLOW_LOCAL=1 npm run dev
```

Then type an absolute folder path (for example `/home/you/code/my-app`) into the scan form. The folder
is scanned in place and nothing is uploaded anywhere. Local paths are never accepted from the address
bar, so a link cannot start a local scan.

**Never set `SHIPCHECK_ALLOW_LOCAL` on a public deployment.** It lets anyone who can reach the server
read the files of any folder the server can read.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `SHIPCHECK_ALLOW_LOCAL` | unset | Set to `1` to allow absolute folder paths in the web app and API. Local use only. |
| `SHIPCHECK_PROXY_HOPS` | `0` | Number of trusted proxies that append to `X-Forwarded-For`. With `0`, the left-most address is used, which is only trustworthy if your edge proxy replaces the header. |
| `NEXT_PUBLIC_SITE_URL` | unset | Absolute site URL used for Open Graph metadata. |

There are no API keys, databases or accounts.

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

## Roadmap

Next (not built yet):

- **Verified patches:** a suggested diff, shown only if a re-scan of the patched code comes back clean.
- **Fix PR:** open the verified patch as a pull request on repositories you own.
- **Optional AI explanations:** through a local model or your own key. Rules still decide what is a bug.

## Project structure

```
src/
  app/                 Next.js App Router: landing page, /scan, /benchmark, /api/scan
  components/site/     Landing page sections, Nav, Footer, Button
  components/scan/     Scan form, progress, report, Markdown export
  engine/              The scanner (server only)
    github-url.ts      The single GitHub URL parser
    fetch.ts           Safe clone and local-folder access
    files.ts           File collection with size and count limits
    detectors/         secrets.ts, history.ts, code.ts and code/ (AST rules and taint)
    rules/             Rule catalog: titles, explanations, fixes, CWE references
    score.ts, scan.ts  Scoring and the scan pipeline
  server/scan/         API helpers: body parsing, rate limits, target validation, protocol
  data/examples/       Stored example report (OWASP NodeGoat)
scripts/
  scan.ts              CLI
  bench-code.ts        Benchmark runner for the code rules
tests/                 engine/, code/ and review/ test suites
docs/                  DECISIONS.md, DESIGN.md, BENCHMARK.md, REVIEW.md, screenshots/
```

## License

MIT. See [LICENSE](LICENSE).
