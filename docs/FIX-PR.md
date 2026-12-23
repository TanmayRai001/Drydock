# Fix PR

Fix PR opens a real pull request that contains Shipcheck's verified patches. It works on a
repository you can push to, using a GitHub token you paste in for that one request. Shipcheck has
no GitHub app, no OAuth client and no server-side secrets, so the feature costs $0 to run.

- API: `POST /api/fix-pr` (`src/app/api/fix-pr/route.ts`)
- Logic: `src/server/github/` (client, validation, patch application, PR text, orchestration)
- Tests: `tests/github/` (a fake GitHub API records every call; GitHub is never contacted)

## How it works

1. **Validate the request** before anything touches the network. The body is JSON of at most
   256 KB: `{ repo, commit?, patches, token, title? }`. There can be up to 50 patches, and each
   `before`/`after` can be up to 20 KB. Every patch must have `verification.verified === true`, and
   its individual checks must agree (it parses, the finding is gone, no new findings). Every patch
   must name its finding's `ruleId` (a known catalog rule; `secret.*` rules are refused because a
   leaked key needs rotating, not a code patch), and no finding id may appear twice. The client's
   `verified` flag is only a first filter: the server checks again in step 4b. File paths
   must be relative, with no `..`, `.` or empty segments, no leading `/`, no `.git` segment, no
   backslashes and no control characters. `before` must have exactly `endLine - startLine + 1`
   lines. Patches in the same file must not change the same lines; fixes on
   neighbouring lines are fine (D24 in [DECISIONS.md](DECISIONS.md)). The repository URL goes through the same
   parser as scans (`src/engine/github-url.ts`).
2. **Read the repository** (`GET /repos/{owner}/{repo}`) to get the default branch, the push
   permission and the archived flag. If you cannot push, or the repository is archived, the request
   stops with `403`. Shipcheck does not fork in v1.
3. **Resolve the base**: the head commit of the default branch and its tree. If the request names
   the scanned `commit` and the branch has moved on since then, Shipcheck still continues. The
   content check in the next step decides whether the patches still apply.
4. **Read and patch every touched file.** The base tree supplies each file's mode, type and size.
   Symlinks, submodules and files over 1 MB are refused. The contents API at the base commit
   supplies the text. For each patch:
   - if lines `startLine..endLine` still equal `before` exactly, they are replaced;
   - otherwise `before` is searched for in the whole file, because code may have moved. Exactly
     one match is replaced;
   - if there is no match, or more than one, the result is `409 conflict` and **nothing is created**.

   Only the lines a patch really changes are written, bottom-up so line numbers stay valid. Patches
   that change the same lines after being moved are a conflict. Lines are compared without their line endings, so CRLF files match.
   Lines that aren't changed keep their original bytes, and new lines use the file's main line
   ending. A UTF-8 byte-order mark is kept.
4b. **Re-check every patched file on the server** (`src/engine/fix/recheck.ts`). The client's
   verification can't be trusted: the request comes from a browser, and AI patches were checked on a
   code region only. So Shipcheck runs its own rules on the whole file before and after patching,
   statically (nothing from the repository is run). For each patch: the original file must report
   the claimed rule inside the patch's lines, the patched file must still parse, that rule must no
   longer fire in the changed lines, and no rule may report more issues in the file than before
   (minus the ones fixed). Files Shipcheck doesn't analyse (not JavaScript or TypeScript, minified,
   vendored, too large) are refused. Any failure is `409 conflict` and **nothing is created**. The
   re-check has a 20 second budget for the whole request. It looks at one file at a time, so an
   issue that spans files (a value tainted in one file and used in another) is outside what it can
   prove.
5. **Write one commit** with the Git Data API: one blob per file, then one tree on top of the base
   tree, then one commit. The commit message lists every fix.
6. **Create the branch** `shipcheck/fix-<shortsha>-<UTC timestamp>` (`POST /git/refs`), pointing
   at that commit. If the name is already taken, Shipcheck retries once with a short random suffix.
7. **Open the pull request** against the default branch. The default title is "Fix N security
   issues found by Shipcheck". If opening it fails, the branch is deleted (best effort) and the
   original error is reported.

Response: `200 { url, branch, number }`, or `{ code, message }` with:

| code | status | when |
|---|---|---|
| `bad_request` | 400 (413 body too large, 415 not JSON) | invalid or unverified input, unknown or secret rule, file over 1 MB, re-check over its time budget |
| `unauthorized` | 401 | GitHub rejected the token |
| `forbidden` | 403 | no push permission, archived, token lacks a permission, cross-site request |
| `not_found` | 404 | repository not found, or the token can't see it |
| `conflict` | 409 | code changed since the scan, ambiguous match, file gone, the server re-check failed, branch or PR already exists |
| `rate_limited` | 429 | our limits, or GitHub's primary or secondary rate limit (`Retry-After` set) |
| `github_error` | 502 | GitHub 5xx, unexpected 422, timeouts, network failures, refused redirects |
| `internal` | 500 | a bug on our side |

Every response has `Cache-Control: no-store`.

### Why the branch is created last

A simple design would create the branch first, then commit, then move the branch to the new
commit. Fix PR instead creates the commit first and the branch last, pointing straight at the
finished commit. Two things follow:

- The branch never exists without the full commit, and conflicts are found before anything is
  written.
- Cleanup is needed in only one case: the branch exists but the pull request could not be opened.

Blobs, trees and commits that no branch points at are invisible, and GitHub garbage-collects them.

## Pull request contents

For each patch the description shows:

- the file and line range;
- the rule (the patch's `ruleId`, a catalog rule id);
- the plain-English summary;
- a verification line: parses, issue gone on re-scan, no new issues in the file, whether the patch
  came from a rule template or an AI draft, and that the check was redone on the whole file at the
  base commit (step 4b). Verification text sent by the client is not shown;
- a note when the code had moved;
- a "Still to do" checklist of follow-ups.

Patches for leaked secrets are refused (see step 1): Shipcheck never patches them, because removing a
key from code does not un-leak it, and the scan result tells you to rotate it instead. A callout says that re-scan verification is not a test suite and that every change
should be reviewed and tested before merging.

Text from the request is untrusted. A scanned repository controls its file names, and AI-drafted
summaries can be steered by repository content. So:

- file paths sit in inline code spans whose fence is longer than any backtick run in the path;
- prose is flattened to one line, HTML-escaped (`<` becomes `&lt;`) and Markdown-escaped;
- `@mentions`, `#123` / `GH-123` references and URL autolinks are broken with a zero-width joiner,
  so the pull request never pings anyone or adds cross-references to other issues. The commit
  message and a custom title get the same mention handling.

The body is capped below GitHub's 65,536-character limit. If it would be longer, it ends with
"…and N more fixes".

## Creating a token

Use a **fine-grained personal access token** limited to the one repository.

1. On GitHub, open your profile picture menu, then **Settings**.
2. In the left sidebar, choose **Developer settings**, then **Personal access tokens**, then
   **Fine-grained tokens**, then **Generate new token**.
3. Give it a name (for example "Shipcheck fix PR") and a short **expiration**, such as 7 days.
4. Under **Resource owner**, choose the account or organization that owns the repository.
5. Under **Repository access**, choose **Only select repositories** and pick the one repository.
6. Under **Repository permissions**, set:
   - **Contents: Read and write** (to create the blobs, tree, commit and branch);
   - **Pull requests: Read and write** (to open the pull request);
   - **Metadata: Read-only**, which GitHub adds automatically.

   Nothing else is needed.
7. Generate the token, copy it, and paste it into Shipcheck. You can revoke it as soon as the pull
   request is open: Settings, then Developer settings, then Personal access tokens, then
   Fine-grained tokens.

Notes:

- Some organizations must approve fine-grained tokens before they work. Until the token is
  approved, GitHub answers with 403 or 404.
- A classic token with the `repo` scope also works, but it can reach every repository you can.
  Prefer the fine-grained token.
- GitHub refuses changes to files under `.github/workflows/` unless the token also has
  **Workflows: Read and write**. Shipcheck's rules do not patch workflow files.

## Token safety

- **One request only.** The token is read from the request body and passed to the GitHub client
  for that request. It is never stored, cached or written anywhere.
- **Never logged or echoed.** The handler logs only the shape of internal errors, with the token
  (and anything shaped like a GitHub token) scrubbed out. GitHub's own error text is scrubbed the
  same way before it reaches a response. Validation messages never include the token's value. The
  client object hides the token from `console.log` and `JSON.stringify`.
- **Only api.github.com.** The base URL is hard-coded, and request paths are checked against a
  strict pattern (no `//`, `..`, `@`, scheme or host). The final URL's origin is checked, and
  redirects are never followed automatically (`redirect: "manual"`). A GET redirect is followed
  only when its `Location` is on `https://api.github.com` itself, which is how GitHub answers for a
  renamed repository. Write requests never follow redirects.
- **Strict token format.** The token must match `[A-Za-z0-9_.-]{20,255}`, so it cannot inject
  headers.
- **Same-site only.** Browser requests marked `Sec-Fetch-Site: cross-site` are refused.

## Abuse limits

| Limit | Value |
|---|---|
| Request body | 256 KB, read with a hard cap (a false `Content-Length` doesn't help) |
| Patches | 50 per request; `before`/`after` 20 KB each; diff 64 KB; summary 1,000 chars; 20 follow-ups |
| File size | 1 MB per patched file |
| Any POST | 30 per client per 10 minutes |
| Pull requests | 5 per client per hour (requests that fail validation don't count) |
| Pull requests, all clients | 60 per hour |
| Concurrent | 4 at a time |
| Timeouts | 15 s per GitHub call, 60 s overall (`maxDuration` 90 s leaves time for branch cleanup) |

The per-client key comes from `src/server/scan/client-key.ts`, the same as for scans. GitHub's
own rate limits are recognised and reported as `429` with GitHub's `Retry-After` or reset time:
`429`, or `403` with `x-ratelimit-remaining: 0`, a `retry-after` header, or a "secondary rate
limit" message.

## Why no fork and no OAuth in v1

- **No OAuth app:** a GitHub OAuth or GitHub App flow needs a client secret on the server, a
  callback URL and somewhere to keep sessions. That is server-side secret management and hosting
  the $0, stateless design avoids. A token pasted for one request needs none of it, and the user
  sees exactly which permissions they grant.
- **No fork:** forking needs extra permissions, and GitHub creates forks asynchronously, so we
  would have to poll until the fork is ready. The pull request would then cross repositories, with
  more ways to fail. The main users, solo developers fixing their own projects, can push to their
  repositories. Without push permission the API says so plainly (`403`).

## Limitations

- Only text files in UTF-8 up to 1 MB; symlinks and submodules are refused.
- Moved code is found only by an exact, unique match of the original lines. Code whose
  whitespace changed is reported as a conflict, so run a fresh scan.
- A patch whose `after` is empty deletes its lines.
- The rate limits are in memory and per process, like the scan limits.
- The pull request is opened against the default branch only.
