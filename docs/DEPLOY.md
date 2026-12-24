# Deploying Drydock for $0

Drydock is one Next.js app: the site, the scan API and the scanner run in the same Node.js process.
The scanner runs `git` to clone public repositories, so the host must be able to run a long-lived Node
process **with the `git` binary available** and a writable temp folder. That rules out most serverless
free tiers (no `git`, short time limits, read-only file systems) and points at container hosts, a free
VM, or your own machine.

> **Check current terms.** Free tiers change often, and I could not check any provider's current offer
> from the build sandbox. Nothing below states a limit as fact. Read the provider's pricing page before
> you rely on it, and set a spending cap or alert wherever the provider offers one.

## The container

The repository has a `Dockerfile` (multi-stage, `node:22-slim`):

1. `deps`: `npm ci --ignore-scripts` (no dependency install scripts run).
2. `build`: `next build` with `DRYDOCK_STANDALONE=1`, which makes `next.config.ts` set
   `output: "standalone"` (outside Docker the normal output is kept, so `npm start` works). The build writes
   `.next/standalone`: a `server.js` plus only the files and dependencies the server needs.
3. `run`: `node:22-slim` plus `git` and `ca-certificates`, the standalone server, `.next/static` and
   `public/`, running as the image's unprivileged `node` user, `node server.js` on `$PORT`
   (default 3000), with a `HEALTHCHECK` on `/api/health`. The app files are owned by root and
   read-only for `node`, except `.next` (Next.js writes its cache there).

```bash
docker build -t drydock \
  --build-arg NEXT_PUBLIC_SITE_URL=https://drydock.example.com \
  --build-arg NEXT_PUBLIC_DRYDOCK_REPO_URL=https://github.com/<owner>/<repo> \
  .
docker run --rm -p 3000:3000 -e DRYDOCK_PROXY_HOPS=1 drydock
curl http://localhost:3000/api/health   # {"status":"ok","git":true}
```

Both build arguments are optional. `NEXT_PUBLIC_*` values are compiled into the pages by `next build`,
so they must be passed with `--build-arg` (or however your host passes build arguments). Setting them
with `docker run -e` has no effect.

No secrets are baked into the image: `.dockerignore` keeps `.env*`, keys, `.git`, tests and docs out of
the build context. Apart from the two public `NEXT_PUBLIC_*` build arguments, all configuration is read
from environment variables at run time.

The build needs network access to the npm registry and to `fonts.googleapis.com` (`next/font` downloads
Geist once at build time and serves it from the app; browsers never contact Google).

### Verified

Round 3, on the Docker engine (29.9.3) in the build sandbox. The sandbox cannot reach `deb.debian.org`,
so **the `apt-get install git ca-certificates` step itself could not be run here.** The test image was
built from a scratch copy of the `Dockerfile` with three differences: the `run` stage used
`node:22-bookworm` (which already ships `git` 2.39.5) instead of `node:22-slim` plus apt, and the
`deps` and `build` stages trusted the sandbox's proxy CA. Everything else was the committed file.

```bash
docker build --network host -f <scratch copy> \
  --build-arg NEXT_PUBLIC_DRYDOCK_REPO_URL=https://github.com/example-owner/drydock -t drydock-test .
docker run -d -p 127.0.0.1:3101:3000 -e DRYDOCK_PROXY_HOPS=1 drydock-test
```

| Check | Result |
|---|---|
| `npm ci --ignore-scripts` and `next build` in the image | Passed (standalone output, 12 static pages). |
| `curl /api/health` | `200 {"status":"ok","git":true}` |
| `docker inspect` health status after the first interval | `healthy` (exit code 0) |
| `/`, `/scan?example=demo`, `/scan?example=nodegoat`, `/benchmark`, `/api/ai-status` | All 200; an unknown path gives 404. |
| User | `id` gives `uid=1000(node)`; the server process runs as `node`. Writing to `/app` or `/app/server.js` is refused; `/app/.next` is writable. |
| Security headers on `/` and `/api/health` | `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` present; no `X-Powered-By`. |
| Real scan: `POST /api/scan` with `{"target":"https://github.com/OWASP/NodeGoat"}` | NDJSON streamed back: 11 `progress` events, then one `result` (grade F, 9 findings, 5 patches all marked verified, 58 files and 20 commits scanned). `/tmp` was empty afterwards. For this run only, the container used the host network and the sandbox proxy and CA, so `git clone` could reach github.com. |
| GitHub links | With `NEXT_PUBLIC_DRYDOCK_REPO_URL` set: 4 links to that URL on `/`. Built without it: no GitHub links at all. |
| Without `git` (`node:22-slim`, apt step removed) | `503 {"status":"degraded","git":false}`, as intended. |
| Size | The test image is 1.72 GB, almost all of it the full `node:22-bookworm` base. The same build on `node:22-slim` without `git` is 424 MB on disk (105 MB compressed); the app layers are about 73 MB. The real image adds `git` and its dependencies on top of that; that number could not be measured here. |

The CI workflow (`.github/workflows/ci.yml`) builds the real `Dockerfile`, including the apt step, on
every push and pull request, and smoke-tests `/api/health` (`"git":true`), the `node` user and `/`.

## Where to host it

| Option | How it fits | Watch out for |
|---|---|---|
| **Your own machine** (`npm run build && npm start`, or the container) | Always free, and the only option where local mode (`DRYDOCK_ALLOW_LOCAL=1`) and a local model are safe, because only you can reach it. Good for the demo video. | Not public. To show it to someone, use a tunnel only for a short session and keep `DRYDOCK_ALLOW_LOCAL` off while it is exposed. |
| **A container host with a free tier** (services that build from a Dockerfile or a Git repo and run a web service) | The Dockerfile is all they need. `git` is in the image. | Check current terms: many free tiers sleep after inactivity (the first request then waits for a cold start), cap memory (a scan of a large repo needs a few hundred MB), cap monthly hours or bandwidth, or require a card. Make sure the service allows outbound HTTPS to `github.com`. |
| **A free VM tier from a cloud provider** | A full Linux VM: install Docker or Node 22 plus `git`, run the container behind a reverse proxy (Caddy or nginx) with HTTPS. Nothing sleeps. | Check current terms: free VMs are usually small, region-limited and may need a card; you are responsible for OS updates, the firewall and TLS. Set a budget alert. |
| **Serverless functions** | Not recommended. | Usually no `git` binary, short execution limits and a read-only file system; scans can take up to two minutes. |
| **A free CI runner as the scan worker** (from the scope document) | Possible later: the engine has no Next.js dependency. | Not built. It would need a queue and a way to return results. |

Whatever the host, run **one instance**: rate limits and the scan queue are kept in process memory, so
several instances would each allow the full rate.

## Deploy for free: checklist

1. Pick a host that can run this Docker image as an always-on web service: a container platform with a
   free tier that builds from a Dockerfile or a Git repository, or a free VM tier running Docker (see the
   table above). Read the provider's current free-tier terms first. Look for: sleep after inactivity,
   memory (a few hundred MB per scan), monthly hours and bandwidth, whether a card is required, and
   whether outbound HTTPS to `github.com` is allowed.
2. Build from the `Dockerfile`. Set the build-time variables `NEXT_PUBLIC_SITE_URL` (your public URL)
   and `NEXT_PUBLIC_DRYDOCK_REPO_URL` (your repository; leave it out to hide the GitHub links).
3. Set the run-time variables: `DRYDOCK_PROXY_HOPS` (usually `1` behind the host's proxy), and
   `DRYDOCK_AI_HOSTS` or `DRYDOCK_ALLOW_BYO_KEY=0`. Most hosts set `PORT` themselves.
4. **Never set `DRYDOCK_ALLOW_LOCAL`.** On a public server it lets anyone read files on the server.
   Leave `DRYDOCK_ENABLE_OLLAMA` unset too.
5. Point the host's health check at `/api/health` and run one instance only.
6. After the deploy: `curl https://<your-site>/api/health` should return `{"status":"ok","git":true}`,
   and a scan of `https://github.com/OWASP/NodeGoat` should finish. Then go through the hardening
   checklist below.

## Vercel

Vercel's ordinary Next.js build has no promise of a `git` binary, so Drydock ships
[`Dockerfile.vercel`](../Dockerfile.vercel), which Vercel builds as a container (a beta feature).
`vercel.json` sets the framework to `container`; without it Vercel builds an ordinary Next.js site,
whose scans fail (`/api/health` reports `"git": false`).
Import the repository, add the environment variable `PORT=3000` and deploy. `ENV PORT` in the file
does not change Vercel's routing port. Never add `DRYDOCK_ALLOW_LOCAL`. `Dockerfile.vercel` also sets `NEXT_PUBLIC_SITE_URL`
(used by link previews) to this project's address: change it if yours differs.

- Vercel overwrites `X-Forwarded-For`, so the default rate-limit key is the visitor's address. Leave
  `DRYDOCK_PROXY_HOPS` and `DRYDOCK_CLIENT_IP_HEADER` unset.
- Vercel may run several instances, and rate limits are kept per instance, so they are looser than on
  a single server.
- Fix PR stays on: a visitor's GitHub token passes through your server for that one request.
- These points come from Vercel's published guides. After deploying, check that `/api/health` reports
  `"git": true`.

## Render

[`render.yaml`](../render.yaml) describes one free Docker web service. In Render: **New**, then
**Blueprint**, pick this repository and apply. It sets the health check and the variables below.

- `DRYDOCK_CLIENT_IP_HEADER=cf-connecting-ip`: Render's proxy chain appends to `X-Forwarded-For` a
  number of times it does not document, so counting hops is unreliable. This relies on developers'
  reports, not on an official Render statement. To check it, make six scans in ten minutes from one
  network (the sixth is refused), then one from another network (it should work).
- `DRYDOCK_ALLOW_BYO_KEY=0`: visitors can't send AI keys through your server.
- Fix PR stays on, so a visitor who uses it sends their GitHub token to your server. It is used for
  that request only and is not stored or logged.

Measured before deploying, not on Render: the standalone server used about 90 MB idle and peaked at
355 MB while scanning OWASP Juice Shop, including two scans at once. A scan of it took about 4 CPU
seconds, so expect tens of seconds on a fraction of a CPU.

## Environment variables

Every variable the code reads, found by searching the source for `DRYDOCK_` and `process.env`:

| Variable | Public server | Default | What it does |
|---|---|---|---|
| `PORT` | set by most hosts | `3000` | Port the server listens on (`server.js` in the image, `next start` outside it). |
| `HOSTNAME` | leave as is | `0.0.0.0` in the image | Address the server binds to. |
| `NEXT_PUBLIC_SITE_URL` | **set** | `http://localhost:3000` | Absolute site URL for Open Graph links. Public by design (no secret). Build time only: compiled into the pages, so pass it to `next build` (Docker: `--build-arg`). |
| `NEXT_PUBLIC_DRYDOCK_REPO_URL` | recommended | unset | Public source repository, shown as the "GitHub" links in the header, footer and landing page. Must be `https://github.com/<owner>/<repo>`; any other value counts as unset. When unset, those links are left out. Build time only, like `NEXT_PUBLIC_SITE_URL`. |
| `DRYDOCK_PROXY_HOPS` | **set** | `0` | How many trusted proxies append to `X-Forwarded-For`. Rate limiting keys on the client address. Most container hosts and a single reverse proxy mean `1`. With `0` the left-most address is used, which a client can forge unless your edge replaces the header. Get this right or the per-client limits are meaningless. |
| `DRYDOCK_CLIENT_IP_HEADER` | behind Cloudflare | unset | A header the outermost proxy always overwrites with the visitor's address. When set, rate limits read only this header and ignore `DRYDOCK_PROXY_HOPS`. Never name a header that reaches the app as the client sent it. |
| `DRYDOCK_ALLOW_LOCAL` | **never** | unset | `1` lets the web app scan absolute folder paths on the server and also enables a local Ollama model. On a public server it lets anyone read any folder the server can read. Local use only. |
| `DRYDOCK_ENABLE_OLLAMA` | normally unset | unset | `1` enables the local-model provider without local folders. Only useful if an Ollama server runs next to Drydock and you accept the GPU or CPU cost of strangers' requests. |
| `DRYDOCK_OLLAMA_URL` | with Ollama only | `http://127.0.0.1:11434` | Where Ollama listens. Read from the server environment only; a URL sent by a browser is ignored. |
| `DRYDOCK_OLLAMA_MODEL` | with Ollama only | unset | Default model name for Ollama. |
| `DRYDOCK_OLLAMA_TIMEOUT_MS` | optional | `90000` (5 000 to 140 000) | Time limit for one Ollama request. |
| `DRYDOCK_OLLAMA_NUM_CTX` | optional | `8192` (2 048 to 32 768) | Context size asked of Ollama. |
| `DRYDOCK_ALLOW_BYO_KEY` | optional | on | `0` turns off bring-your-own-key AI providers. Keys are used for one request and never stored or logged. |
| `DRYDOCK_AI_HOSTS` | recommended | unset (any public host) | Comma-separated allow-list of hosts that bring-your-own-key requests may go to (`*.example.com` allows subdomains). Private and internal addresses are always refused. Restricting it limits what your server can be asked to call. |
| `DRYDOCK_AI_TIMEOUT_MS` | optional | `90000` (5 000 to 140 000) | Time limit for one remote AI request. |
| `DRYDOCK_STANDALONE` | set by the Dockerfile | unset | Build time only. `1` makes `next build` write standalone output (`.next/standalone/server.js`). Outside Docker leave it unset so `npm start` works. |

There are no API keys to set: the server needs none. Fix PR uses a GitHub token the user pastes for
that one request; AI providers use the user's own key the same way.

## Hardening checklist

Before the link goes public:

- [ ] `DRYDOCK_ALLOW_LOCAL` is **not** set (check the host's environment page, not just your notes).
- [ ] `DRYDOCK_PROXY_HOPS` matches the number of proxies in front of the app. Test it: send a request
      with a forged `X-Forwarded-For` and confirm the rate limit still applies to you.
- [ ] HTTPS only. Most hosts terminate TLS for you; on a VM, put Caddy or nginx in front and redirect HTTP.
- [ ] One instance, so the in-memory rate limits and the two-scan concurrency cap hold.
- [ ] The container runs as the non-root `node` user (the Dockerfile does this; don't override `USER`).
- [ ] Outbound network: the app needs HTTPS to `github.com` (clones) and, for Fix PR, `api.github.com`.
      If the host lets you restrict egress, allow those and any AI hosts you list in `DRYDOCK_AI_HOSTS`,
      and block cloud metadata addresses such as `169.254.169.254`.
- [ ] Ollama off unless you mean it (`DRYDOCK_ENABLE_OLLAMA` unset).
- [ ] `DRYDOCK_AI_HOSTS` set to the providers you expect, or `DRYDOCK_ALLOW_BYO_KEY=0`.
- [ ] Logs: the app writes only short error lines, with keys and tokens scrubbed out. Don't add
      request-body logging at the host or proxy level, since fix and Fix PR requests carry a user's key
      or token.
- [ ] Spending: set a budget alert or hard cap where the provider allows it, and check that the plan
      really is free (some need a card and bill past a limit).
- [ ] Health check: point the host's health check at `/api/health`. It returns 503 if `git` is missing.
- [ ] Security headers: open the site and confirm `Content-Security-Policy`, `X-Frame-Options: DENY` and
      `X-Content-Type-Options: nosniff` are present (they come from `next.config.ts`).
- [ ] Rebuild the image regularly to pick up Node.js, Debian and `git` security fixes.

## Running locally instead

```bash
npm install
npm run build && npm start                     # hosted mode, http://localhost:3000
DRYDOCK_ALLOW_LOCAL=1 npm run dev            # local mode: scan folders, use a local model
```

Local mode is the privacy story: code never leaves the machine, and a local model through Ollama keeps
the AI layer on the machine too.
