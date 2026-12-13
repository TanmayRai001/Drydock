# Shipcheck: one container that serves the site and runs scans.
#
#   docker build -t shipcheck .
#   docker run --rm -p 3000:3000 -e SHIPCHECK_PROXY_HOPS=1 shipcheck
#
# The scanner shells out to `git` to clone public repos, so the runtime image includes git.
# No secrets are baked in: configuration comes from environment variables at run time
# (see docs/DEPLOY.md). Never set SHIPCHECK_ALLOW_LOCAL on a public server.

# ---- 1. Install all dependencies (dev ones are needed to build) ----
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: no dependency install scripts run during the build.
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- 2. Build ----
# SHIPCHECK_STANDALONE=1 makes next.config.ts set output: "standalone", so the build writes
# .next/standalone: server.js plus only the files and dependencies the server traced as needed.
FROM node:22-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    SHIPCHECK_STANDALONE=1
# NEXT_PUBLIC_* values are compiled into the pages by `next build`, so they are build arguments,
# not run-time variables. Both are optional and public (no secrets):
#   --build-arg NEXT_PUBLIC_SITE_URL=https://shipcheck.example.com
#   --build-arg NEXT_PUBLIC_SHIPCHECK_REPO_URL=https://github.com/<owner>/<repo>
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_SHIPCHECK_REPO_URL
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---- 3. Runtime ----
FROM node:22-slim AS run
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

WORKDIR /app
# Only the standalone server, its static assets and public/. Owned by root and read-only for the
# app user, except .next, which Next.js writes its cache into.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
RUN chown node:node .next

# The image's built-in unprivileged user. Clones go to the system temp folder (/tmp).
USER node

EXPOSE 3000

# Uses Node's fetch, so no curl in the image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# server.js reads PORT and HOSTNAME from the environment.
CMD ["node", "server.js"]
