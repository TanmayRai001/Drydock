# Deploying Shipcheck for $0

Shipcheck is one Next.js app: the site, the scan API and the scanner run in the same Node.js process.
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
2. `build`: `next build` with `SHIPCHECK_STANDALONE=1`, which makes `next.config.ts` set
   `output: "standalone"` (outside Docker the normal output is kept, so `npm start` works). The build writes
   `.next/standalone`: a `server.js` plus only the files and dependencies the server needs.
3. `run`: `node:22-slim` plus `git` and `ca-certificates`, the standalone server, `.next/static` and
   `public/`, running as the image's unprivileged `node` user, `node server.js` on `$PORT`
   (default 3000), with a `HEALTHCHECK` on `/api/health`. The app files are owned by root and
   read-only for `node`, except `.next` (Next.js writes its cache there).

```bash
docker build -t shipcheck .
docker run --rm -p 3000:3000 -e SHIPCHECK_PROXY_HOPS=1 shipcheck
curl http://localhost:3000/api/health   # {"status":"ok","git":true}
```

No secrets are baked into the image: `.dockerignore` keeps `.env*`, keys, `.git`, tests and docs out of
the build context, and all configuration is read from environment variables at run time.

The build needs network access to the npm registry and to `fonts.googleapis.com` (`next/font` downloads
Geist once at build time and serves it from the app; browsers never contact Google).

### What was tested

From the build sandbox, on the Docker engine available there (round 2, with standalone output):

- The `deps` and `build` stages ran: `npm ci` and `next build` succeeded.
- The runtime image started as `uid=1000(node)` (it can't write to `/app`), served `/`,
  `/scan?example=demo`, `/benchmark` and `/api/ai-status` with HTTP 200, and `/api/fix` loaded the
  Anthropic SDK and answered with a mapped error (the sandbox container had no route out).
- Outside Docker, a copy of `.next/standalone` in an unrelated folder (so it could not fall back to
  the project's `node_modules`) ran a real scan of OWASP NodeGoat through `POST /api/scan` (9
  findings, 5 verified patches) and reached Anthropic's API through `POST /api/fix`.
- **Not tested:** the `apt-get install git ca-certificates` step. The sandbox cannot reach
  `deb.debian.org`, so the test image was built with that one step removed. Without `git`,
  `/api/health` answered `503 {"status":"degraded","git":false}` and Docker marked the container
  unhealthy, which is the intended behaviour. On a normal network the step is standard Debian usage.
- The sandbox needed its proxy CA added to the build stages; that was done in a scratch copy of the
  Dockerfile only. The committed `Dockerfile` has no sandbox changes.
- The image is about 420 MB (about 105 MB compressed). Before standalone output it was about 1 GB,
  most of it `node_modules`.

## Where to host it

| Option | How it fits | Watch out for |
|---|---|---|
| **Your own machine** (`npm run build && npm start`, or the container) | Always free, and the only option where local mode (`SHIPCHECK_ALLOW_LOCAL=1`) and a local model are safe, because only you can reach it. Good for the demo video. | Not public. To show it to someone, use a tunnel only for a short session and keep `SHIPCHECK_ALLOW_LOCAL` off while it is exposed. |
| **A container host with a free tier** (services that build from a Dockerfile or a Git repo and run a web service) | The Dockerfile is all they need. `git` is in the image. | Check current terms: many free tiers sleep after inactivity (the first request then waits for a cold start), cap memory (a scan of a large repo needs a few hundred MB), cap monthly hours or bandwidth, or require a card. Make sure the service allows outbound HTTPS to `github.com`. |
| **A free VM tier from a cloud provider** | A full Linux VM: install Docker or Node 22 plus `git`, run the container behind a reverse proxy (Caddy or nginx) with HTTPS. Nothing sleeps. | Check current terms: free VMs are usually small, region-limited and may need a card; you are responsible for OS updates, the firewall and TLS. Set a budget alert. |
| **Serverless functions** | Not recommended. | Usually no `git` binary, short execution limits and a read-only file system; scans can take up to two minutes. |
| **A free CI runner as the scan worker** (from the scope document) | Possible later: the engine has no Next.js dependency. | Not built. It would need a queue and a way to return results. |

Whatever the host, run **one instance**: rate limits and the scan queue are kept in process memory, so
several instances would each allow the full rate.

## Environment variables

Every variable the code reads, found by searching the source for `SHIPCHECK_` and `process.env`:

| Variable | Public server | Default | What it does |
|---|---|---|---|
| `PORT` | set by most hosts | `3000` | Port the server listens on (`server.js` in the image, `next start` outside it). |
| `HOSTNAME` | leave as is | `0.0.0.0` in the image | Address the server binds to. |
| `NEXT_PUBLIC_SITE_URL` | **set** | `http://localhost:3000` | Absolute site URL for Open Graph links. It is public by design (no secret). Must be set at **build** time, since `NEXT_PUBLIC_*` values are compiled into the page. |
| `SHIPCHECK_PROXY_HOPS` | **set** | `0` | How many trusted proxies append to `X-Forwarded-For`. Rate limiting keys on the client address. Most container hosts and a single reverse proxy mean `1`. With `0` the left-most address is used, which a client can forge unless your edge replaces the header. Get this right or the per-client limits are meaningless. |
| `SHIPCHECK_ALLOW_LOCAL` | **never** | unset | `1` lets the web app scan absolute folder paths on the server and also enables a local Ollama model. On a public server it lets anyone read any folder the server can read. Local use only. |
| `SHIPCHECK_ENABLE_OLLAMA` | normally unset | unset | `1` enables the local-model provider without local folders. Only useful if an Ollama server runs next to Shipcheck and you accept the GPU or CPU cost of strangers' requests. |
| `SHIPCHECK_OLLAMA_URL` | with Ollama only | `http://127.0.0.1:11434` | Where Ollama listens. Read from the server environment only; a URL sent by a browser is ignored. |
| `SHIPCHECK_OLLAMA_MODEL` | with Ollama only | unset | Default model name for Ollama. |
| `SHIPCHECK_OLLAMA_TIMEOUT_MS` | optional | `90000` (5 000 to 140 000) | Time limit for one Ollama request. |
| `SHIPCHECK_OLLAMA_NUM_CTX` | optional | `8192` (2 048 to 32 768) | Context size asked of Ollama. |
| `SHIPCHECK_ALLOW_BYO_KEY` | optional | on | `0` turns off bring-your-own-key AI providers. Keys are used for one request and never stored or logged. |
| `SHIPCHECK_AI_HOSTS` | recommended | unset (any public host) | Comma-separated allow-list of hosts that bring-your-own-key requests may go to (`*.example.com` allows subdomains). Private and internal addresses are always refused. Restricting it limits what your server can be asked to call. |
| `SHIPCHECK_AI_TIMEOUT_MS` | optional | `90000` (5 000 to 140 000) | Time limit for one remote AI request. |
| `SHIPCHECK_STANDALONE` | set by the Dockerfile | unset | Build time only. `1` makes `next build` write standalone output (`.next/standalone/server.js`). Outside Docker leave it unset so `npm start` works. |

There are no API keys to set: the server needs none. Fix PR uses a GitHub token the user pastes for
that one request; AI providers use the user's own key the same way.

## Hardening checklist

Before the link goes public:

- [ ] `SHIPCHECK_ALLOW_LOCAL` is **not** set (check the host's environment page, not just your notes).
- [ ] `SHIPCHECK_PROXY_HOPS` matches the number of proxies in front of the app. Test it: send a request
      with a forged `X-Forwarded-For` and confirm the rate limit still applies to you.
- [ ] HTTPS only. Most hosts terminate TLS for you; on a VM, put Caddy or nginx in front and redirect HTTP.
- [ ] One instance, so the in-memory rate limits and the two-scan concurrency cap hold.
- [ ] The container runs as the non-root `node` user (the Dockerfile does this; don't override `USER`).
- [ ] Outbound network: the app needs HTTPS to `github.com` (clones) and, for Fix PR, `api.github.com`.
      If the host lets you restrict egress, allow those and any AI hosts you list in `SHIPCHECK_AI_HOSTS`,
      and block cloud metadata addresses such as `169.254.169.254`.
- [ ] Ollama off unless you mean it (`SHIPCHECK_ENABLE_OLLAMA` unset).
- [ ] `SHIPCHECK_AI_HOSTS` set to the providers you expect, or `SHIPCHECK_ALLOW_BYO_KEY=0`.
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
SHIPCHECK_ALLOW_LOCAL=1 npm run dev            # local mode: scan folders, use a local model
```

Local mode is the privacy story: code never leaves the machine, and a local model through Ollama keeps
the AI layer on the machine too.
