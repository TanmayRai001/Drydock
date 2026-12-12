# Demo: a 90-second walkthrough, and how the examples are made

## The demo repository

`scripts/make-demo-repo.ts` writes a small notes app, "demo/notes-api" (an Express API with Postgres plus a
little Next.js front end), as a fresh git repository with ten commits. It was written to be insecure and is
not a real project or company. It is never installed or run.

```bash
npx tsx scripts/make-demo-repo.ts /tmp/notes-api      # the folder must not exist or be empty
```

The output is deterministic: same files, fixed author (`Demo Developer <demo@example.com>`) and dates, so the
same commit SHAs every time (HEAD `202b174` with git's default SHA-1 object format).

| Commit | Message | What it seeds |
|---|---|---|
| 1 | Initial commit: Express API skeleton | |
| 2 | Add notes routes backed by Postgres | `inject.sql`: `pool.query(\`SELECT * FROM notes WHERE id = ${id}\`)` |
| 3 | Add Stripe checkout for the Pro plan | `.env` with a fake Stripe live key |
| 4 | Add login with JWT session cookie | `auth.jwt` (secret in the code), `redirect.open` (`res.redirect(req.query.next)`) |
| 5 | Add Next.js front end for notes | `xss.dangerous-html` (`dangerouslySetInnerHTML` with note HTML) |
| 6 | Add usage stats and notes export endpoints | `inject.code` (`eval(req.query.days)`), `inject.command` (`exec` with a template string) |
| 7 | Remove .env from the repo | the key is gone from the tree but `secret.history` still finds it |
| 8 | Add upgrade button to the web app | `secret.client-exposed` (`NEXT_PUBLIC_STRIPE_SECRET_KEY`) |
| 9 | Allow the web app to call the API with cookies (CORS) | `config.cors` (`origin: true` with `credentials: true`) |
| 10 | Update README with setup steps and API table | |

The scan also reports a path traversal on the export download (`res.download` with the same name) and the
JWT secret as a possible hardcoded secret. Twelve findings, score 0, grade F.

With the fix engine, seven findings get a verified rule patch: SQL (`$1` placeholder), eval (`Number()` plus a
400 for non-numbers), the shell command, the path traversal, the open redirect, the unsafe HTML and CORS.
The secrets get none by design (the fix is to rotate the key), and the JWT patch is withheld because the line
it changes holds the secret itself; those findings get the written fix and a fix prompt.

The fake key is built at runtime (`"sk_" + "live_" + "SHIPCHECKDEMO" + seeded letters`). It matches the
Stripe pattern so the detectors fire, but it is not a key and it never appears literally in this repository.

## Rebuilding the stored example reports

`/scan?example=demo` and `/scan?example=nodegoat` load stored JSON from `src/data/examples/`. To rebuild both:

```bash
npx tsx scripts/make-examples.ts                      # demo + NodeGoat (clones NodeGoat, depth 20)
npx tsx scripts/make-examples.ts --only demo          # demo only, no network
npx tsx scripts/make-examples.ts --only nodegoat --nodegoat-dir ~/src/NodeGoat   # use an existing clone
```

The script runs the real scanner (`scanDirectory`), and the fix engine when it attaches patches, so verified
patches appear in the stored reports once it does. Before writing each file it checks the JSON and refuses to
write it if it finds any 12-character run of a secret from the scanned files or their history, any unredacted
provider-format key, or an absolute path of the build machine (temp folder, home folder, the clone path).
`npm test` repeats those checks on the committed files (`tests/demo/demo.test.ts`).

Rebuild the examples after any change to the rules, the scoring or the fix templates, then check the
landing page's diff section (`src/components/site/VerifiedFix.tsx`) still matches the SQL patch in
`demo.json`.

## The 90-second video

Set up before recording: `npm run build && npm start`, a 1440x900 browser window, zoom 100%, the landing page
open at the top. Leave `SHIPCHECK_ALLOW_LOCAL` off; the video shows hosted mode. Rehearse once so the stored
report is cached.

| Time | Do | Say |
|---|---|---|
| 0:00 to 0:10 | Landing page, hero. Hover the report mock. | "AI tools write code faster than people read it. Shipcheck is a security check for that code: paste a GitHub repo, get the few things to fix first, in plain English." |
| 0:10 to 0:20 | Scroll to the history timeline and let it play. | "It reads the last 20 commits too. A key you deleted is still in history, so it tells you to rotate it, not just delete it." |
| 0:20 to 0:30 | Scroll to the diff section. Point at "Verified: re-scan clean". | "When a rule has a fix template it writes the patch, then scans the patched file again. You only see the diff if the bug is gone and nothing new appeared." |
| 0:30 to 0:35 | Click **View an example report** in the hero (or "Open the demo report"). | "This is a demo app I generated to be insecure: ten commits, a Stripe key added and then removed." |
| 0:35 to 0:50 | Score and the deductions table. Then the three "Fix these first" cards. | "The score starts at 100 and every deduction is listed. Then the three findings to fix first: a shell command built from the URL, an eval on user input, and the deleted Stripe key." |
| 0:50 to 1:05 | Open the SQL injection finding. Show the traced flow, then its verified patch. | "Each finding says what an attacker can do, traces the input from the request to the query inside the function, and here is the verified patch: a `$1` parameter instead of string building." |
| 1:05 to 1:15 | Show the AI settings briefly (no key typed on camera) and the Fix PR button. | "An AI layer is optional: a local model, or your own key, used for one request and never stored. Rules still decide what is a bug. On a repo you own, the patch can go straight into a pull request." |
| 1:15 to 1:25 | Back to the landing page, scroll to the benchmark link and click it. | "I measured the rules on deliberately vulnerable apps and real projects. The precision and every miss are written up." |
| 1:25 to 1:30 | Return to the hero. | "It's free, open source, and in local mode your code never leaves your machine." |

Notes for the recording:

- Never type a real key or token on screen. If you demo Fix PR live, use a throwaway repository you own and a
  fine-grained token limited to it, revoke the token right after, and cut the frame where it is pasted.
- The demo report is a stored result, and the page says so ("Nothing was scanned just now"). If you want to
  show a live scan, scan a public repository you own, not a stranger's.
- Keep the numbers on screen consistent with what you say: score 0 and grade F for the demo app are correct.
