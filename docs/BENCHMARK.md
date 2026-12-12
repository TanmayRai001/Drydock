# Code-rule benchmark

This page measures the AST code rules (`src/engine/detectors/code`) on deliberately vulnerable apps
and on real open-source projects. Every number below comes from running the script and reading the
code behind each finding by hand. Nothing here is estimated.

## Method

1. Shallow-cloned each repository (`git clone --depth 1`) into a scratch folder. Nothing was installed,
   built or run from these repositories.
2. Ran `npx tsx scripts/bench-code.ts <dir> --flows`. The script walks the folder (skipping
   `node_modules`, `dist`, `build`, `.next`, `vendor`, `coverage`), reads every `.js/.jsx/.ts/.tsx/.mjs/.cjs`
   file, builds `SourceFile` objects and calls `analyzeCode`, the same function `detectCode` uses.
3. Read the code behind every finding and marked it as:
   - **TP (true positive):** the reported pattern exists and, as far as reading the code shows,
     an attacker (or, for config rules, anyone reading the repo) can actually use it.
   - **FP (false positive):** the code is not exploitable the way the finding says.
4. Listed the known vulnerabilities in each app that fall inside a rule's scope but were **not** reported
   (misses), using the apps' own documentation (NodeGoat tutorial, DVNA solution pages, Juice Shop challenge
   list and inline `vuln-code-snippet` markers).
5. Findings in test code (`inTestCode: true`) are listed but left out of precision. The product shows them
   but does not score them.

Precision = TP / (TP + FP). Recall is not given as a single number because the full list of
vulnerabilities in these apps is not known. Known misses are listed one by one instead.

Versions scanned (commit, commit date):

| Repository | Commit | Date | Files analyzed | Time |
|---|---|---|---|---|
| OWASP/NodeGoat | c5cb68a | 2023-06-21 | 44 | 67 ms |
| appsecco/dvna | 9ba473a | 2023-11-08 | 12 (2 minified vendor files skipped) | 37 ms |
| juice-shop/juice-shop | 9fdb1f8 | 2026-12-08 | 652 (27 code-fix snippets that are not valid TS, 1 file > 300 KB, 2 vendor) | 775 ms |
| umami-software/umami | 71b7be5 | 2026-12-02 | 1,546 | 1,170 ms |
| shadcn-ui/taxonomy | 298a885 | 2026-04-20 | 129 | 138 ms |
| gothinkster/node-express-realworld-example-app | 30b68e1 | 2024-01-04 | 38 | 60 ms |
| hagopj13/node-express-boilerplate | 179ae84 | 2023-08-12 | 50 | 73 ms |
| documenso/documenso | d95266f | 2026-12-11 | 2,498 | 2,353 ms |
| sidorares/node-mysql2 | 6b5f310 | 2026-12-10 | 500 | 581 ms |

## Results on deliberately vulnerable apps

App code only (Juice Shop's `data/static/codefixes` snippets and test files are reported separately below).

| Rule | NodeGoat TP / FP | DVNA TP / FP | Juice Shop TP / FP | Known misses (in rule scope) |
|---|---|---|---|---|
| inject.sql | 0 / 0 | 1 / 0 | 2 / 0 | none known |
| inject.nosql | 1 / 0 | n/a | 4 / 0 | none known |
| inject.command | 0 / 0 | 1 / 0 | 0 / 0 | none known |
| inject.code | 3 / 0 | 1 / 0 | 1 / 0 | DVNA `mathjs.eval(req.body.eqn)`; Juice Shop `b2bOrder.ts` (`vm.runInContext` with a fixed string but user data in the sandbox) |
| xss.dangerous-html | 0 / 0 | 0 / 0 | 7 / 3 | Angular `[innerHTML]` bindings in `.html` templates (templates are not scanned) |
| xss.reflected | 0 / 0 | 0 / 0 | 0 / 0 | XSS in server templates (NodeGoat swig with `autoescape: false`, DVNA EJS `<%-`); Juice Shop video subtitles (value read from a file, not from the request) |
| redirect.open | 1 / 0 | 1 / 0 | 1 / 0 | none known |
| path.traversal | 0 / 0 | 0 / 0 | 0 / 2 | Juice Shop `fileServer.ts` null-byte bypass (input checked in one function, used in another); Juice Shop zip-slip in `fileUpload.ts` (source is zip entry names, not the request); DVNA `res.render(... req.params.vuln + '/scenario')` template include |
| auth.jwt | 0 / 0 | 0 / 0 | 1 / 0 | Juice Shop "none" algorithm acceptance (comes from `jws` library behaviour, not visible in a call) |
| config.cors | 0 / 0 | 0 / 0 | 1 / 0 | none known |
| crypto.weak-password-hash | 0 / 0 | 0 / 0 | 0 / 0 | Juice Shop `insecurity.hash()` is MD5 and is used for passwords in `models/user.ts`, but the function name and argument (`data`) say nothing about passwords and the use is in another file |
| config.insecure-session | 1 / 0 | 2 / 0 | 0 / 0 | NodeGoat leaves `httpOnly`/`secure` unset (the rule only flags explicit `false`) |
| **Total** | **6 / 0** | **6 / 0** | **17 / 5** | |

**Precision on app code: 29 TP / 34 findings = 85.3%.**
By confidence: `high` 17 of 19 correct (89.5%), `medium` 12 of 15 correct (80.0%).

### Every finding

NodeGoat (6, all TP)

| Finding | Verdict |
|---|---|
| `inject.code` contributions.js:32, 33, 34: `eval(req.body.preTax)` etc. (critical, traced) | TP: documented A1 server-side JS injection |
| `inject.nosql` allocations-dao.js:78: `$where` built from `threshold` (medium, untraced) | TP: documented A1 NoSQL injection; `threshold` comes from `req.query` in another file, so the flow is not traced |
| `redirect.open` routes/index.js:72: `res.redirect(req.query.url)` | TP: documented unvalidated redirect |
| `config.insecure-session` server.js:82: `secret: cookieSecret` whose literal value lives in `config/env/all.js:8` (medium) | TP: documented A5 misconfiguration; found through the project-wide index of literal `*Secret` properties |

DVNA (6, all TP)

| Finding | Verdict |
|---|---|
| `inject.sql` appHandler.js:11: query concatenated with `req.body.login` | TP: A1 SQL injection |
| `inject.command` appHandler.js:39: `exec('ping -c 2 ' + req.body.address)` | TP: A1 command injection |
| `inject.code` appHandler.js:218: `node-serialize` `unserialize(req.files.products.data…)` | TP: A8 insecure deserialization (code execution) |
| `redirect.open` appHandler.js:188: `res.redirect(req.query.url)` | TP: unvalidated redirect |
| `config.insecure-session` server.js:24 literal `'keyboard cat'` secret, server.js:27 `secure: false` | TP, TP |

Juice Shop (22 in app code: 17 TP, 5 FP)

| Finding | Verdict |
|---|---|
| `inject.sql` routes/login.ts:34, routes/search.ts:23 | TP: login bypass and UNION/DB-schema challenges |
| `inject.nosql` showProductReviews.ts:36, trackOrder.ts:18 (`$where`, traced) | TP: NoSQL DoS / exfiltration challenges |
| `inject.nosql` updateProductReviews.ts:17 (`{ _id: req.body.id }`, medium) | TP: NoSQL manipulation challenge |
| `inject.nosql` likeProductReviews.ts:25 (`{ _id: id }` from `req.body.id`, medium) | TP, low impact: operator injection is possible but only changes which review gets a like |
| `inject.code` userProfile.ts:65 `eval(code)` (medium, untraced) | TP: SSTi challenge (username from the database is evaluated) |
| `redirect.open` redirect.ts:18 (medium: an allow-list check is present) | TP: the allow-list uses substring matching and is bypassable (documented challenge) |
| `auth.jwt` lib/insecurity.ts:54 private key literal in `jwt.sign` | TP: forged-JWT challenges |
| `config.cors` server.ts:183 bare `cors()` (low) | TP |
| `xss.dangerous-html` search-result.component.ts:146 (traced from `this.route.snapshot.queryParams.q`) | TP: DOM XSS challenge |
| `xss.dangerous-html` about:120, administration:74, administration:92, last-login-ip:40, search-result:113, track-result:49 (untraced, medium) | TP: persisted/reflected XSS challenges (feedback, user email, header-stored IP, product description, order id) |
| `xss.dangerous-html` data-export:58 (server-generated captcha SVG), score-board:103 (static challenge descriptions), hacking-instructor:126 (static tutorial hints) | FP ×3: the HTML is written by the app itself |
| `path.traversal` vulnCodeFixes.ts:83, vulnCodeSnippet.ts:90 (`'./data/static/codefixes/' + key`) | FP ×2: `key` must first match a known challenge (`retrieveCodeSnippet` / `readFixes` return 404 otherwise). The check is a lookup in another function, which the intra-function model cannot see |

Test code (not scored): Juice Shop `test/api/2fa.test.ts:80` (literal JWT secret in a test) and
`test/cypress/e2e/contact.spec.ts:263` (`eval` in a Cypress test).

### Juice Shop code-fix snippets as a labelled set

`data/static/codefixes/` holds alternative versions of vulnerable functions; the file marked
`_correct` is the intended fix. That makes a small labelled test set.

| Snippet family | Vulnerable variants reported | `_correct` variant reported |
|---|---|---|
| dbSchemaChallenge (SQL) | 2 of 2 (`_3` at medium confidence because of a blacklist regex check) | no |
| unionSqlInjectionChallenge (SQL) | 2 of 2 | no |
| noSqlReviewsChallenge (NoSQL) | 2 of 2 | no (the fix adds `typeof req.body.id !== 'string'`) |
| forgedReviewChallenge (NoSQL field) | 2 of 2 | **yes (FP)**: the fix restricts the filter to the author's own reviews, which removes the impact, but `_id` still comes unchecked from the body |
| restfulXssChallenge (Angular bypass) | 1 of 1 variant using `bypassSecurityTrustHtml` | no |

10 findings, 9 TP, 1 FP. 27 other snippets are fragments that do not parse and were skipped.

## Results on real open-source projects (false-positive check)

These projects are not meant to be vulnerable, so every finding was checked as a possible false alarm.

| Project | Findings | Verdict |
|---|---|---|
| umami (Next.js + Prisma, lots of raw SQL built with parameters) | 0 | n/a |
| taxonomy (Next.js app router) | 0 | n/a |
| node-express-realworld-example-app | 2 | TP: `jwt.sign(…, process.env.JWT_SECRET \|\| 'superSecret')` (medium); TP: bare `cors()` (low) |
| node-express-boilerplate | 1 | TP: bare `cors()` (low). `app.options('*', cors())` in the same file is merged into the same finding |
| documenso | 3 | `Access-Control-Allow-Origin: *` on the public stats API (low): accurate, and deliberate according to a code comment; `dangerouslySetInnerHTML` of an admin-authored site banner: FP (only admins write it); mermaid SVG in the docs app: FP, in test/docs code, not scored |
| node-mysql2 | 1 | TP: `benchmarks/http-select-and-render.js` runs `conn.query(sql)` where `sql` is `q.searchParams.get('q')`. It is a benchmark server, but the flow is real |

Scored findings: 6, of which 5 are accurate and 1 is a false alarm.

## Changes made because of this benchmark

Each change came from a specific FP or miss above and has a regression test in `tests/code/`:

- Destructured request handlers (`({ query }: Request, res) =>`, Juice Shop style) and typed `req: Request`
  params are request sources. Before this, the Juice Shop redirect was missed.
- Angular `this.route.snapshot.queryParams` is a source (Juice Shop DOM XSS became traced).
- `node-serialize` `unserialize()` added to `inject.code`, and `req.files` (express-fileupload) became a source. It is not
  a source for path rules, because upload objects also carry server-chosen temp paths.
- A `typeof x !== 'string'` check suppresses the NoSQL field finding (Juice Shop `_correct` fix).
- One NoSQL field finding per request field per function (Juice Shop reused one id in four queries).
- `.includes('/')`-style checks count as path containment (Juice Shop key/log servers).
- Indexing into a constant array is safe (Juice Shop captcha `eval` of random arithmetic).
- `cond.includes(x) ? x : default` is an allow-list and clears taint (Juice Shop upload extension).
- Mongo `update*()` needs two arguments. A one-argument `update(values)` is an ORM instance update (Sequelize).
- Untraced findings are not reported in build/benchmark tooling (`Gruntfile.js`, top-level `scripts/`,
  `benchmarks/`). This removed a NodeGoat Gruntfile command finding whose input was the developer's CLI argument.
- Config members (`config.table1`), database-generated ids (`result.insertId`) and serialisers/renderers
  (`JSON.stringify`, `renderToString`, QR `renderSVG`) are not treated as attacker input for untraced reports
  (node-mysql2 tests, documenso).
- Literal secrets in config modules (`cookieSecret: "…"` in `config/env/all.js`) are linked to the session/JWT
  call that reads them from another file.

## Honest limitations

- **Intra-function taint only.** A value checked in one function and used in another (Juice Shop
  `fileServer.ts`, the code-fix lookups) is not understood. Both a miss and the two path FPs come from this.
- **Untraced XSS findings cannot tell trusted HTML from user HTML.** `dangerouslySetInnerHTML={{ __html: x }}`
  is reported at medium/medium whenever `x` is not provably safe. On Juice Shop 7 of 10 such reports were real,
  and 3 were app-authored HTML. This is the noisiest rule. Its severity is medium, and it says "medium confidence".
- **Templates are not scanned.** EJS/Pug/Swig/Handlebars/Angular HTML templates are outside the JS/TS AST, so
  server-side template XSS (NodeGoat, DVNA) and Angular `[innerHTML]` bindings are missed.
- **Names matter for some rules.** `crypto.weak-password-hash` needs a password-like name near the hash call;
  an MD5 helper named `hash(data)` used for passwords elsewhere is missed. SQL detection needs SQL-looking text
  or a database-looking receiver (`db`, `pool`, `knex`, `sequelize`, …).
- **Sanitiser knowledge is a list.** Custom escaping helpers we don't recognise leave the taint in place (a
  possible FP), and custom "sanitisers" that don't actually sanitise do clear it, but only when called
  through a function whose result we don't propagate (a possible miss).
- **Validation is detected loosely.** Passing a value to `isX()`, `validate*()`, `.test()`, `.includes()` and similar lowers
  confidence to medium instead of suppressing the finding. We do not check that the validation is correct.
- **Rules outside this set are not attempted:** SSRF, XXE, IDOR/missing access control, CSRF, log injection,
  ReDoS, prototype pollution, template injection. Several documented NodeGoat/DVNA/Juice Shop lessons are in
  these classes and are not counted as misses above.
- The benchmark is small (three vulnerable apps, six real projects) and the TP/FP judgments were made by
  one engineer reading the code.

Reproduce: clone the repositories at the commits above, then run
`npx tsx scripts/bench-code.ts <dir> --flows`.
