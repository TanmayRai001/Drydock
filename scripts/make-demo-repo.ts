/**
 * Builds the Shipcheck demo repository: a small "AI-built" notes app (Express API plus a little
 * Next.js front end) with a handful of seeded security bugs and a git history in which a Stripe
 * live key is committed and later "removed".
 *
 *   npx tsx scripts/make-demo-repo.ts <outDir>
 *
 * The output is deterministic: same files, same commit dates and author, so the same commit SHAs
 * on every run with the same git object format. Nothing is installed, built or executed: the
 * package.json lists dependencies only so the code reads like a real project.
 *
 * The fake Stripe key is built at runtime from a seeded PRNG ("sk_" + "live_" + "SHIPCHECKDEMO"
 * + random letters). It matches the detector's pattern but is not a real key, and it never
 * appears literally in this file or anywhere else in the Shipcheck repository.
 *
 * Seeded bugs (rule id → file):
 *   secret.history         .env added in commit 3, deleted in commit 7 (Stripe live key)
 *   inject.sql             server/routes/notes.ts   pg query built with a template string
 *   inject.code            server/routes/stats.ts   eval() on a numeric query parameter
 *   redirect.open          server/routes/auth.ts    res.redirect(req.query.next)
 *   auth.jwt               server/auth.ts           JWT signed with a secret written in the code
 *   inject.command         server/routes/export.ts  exec() with a template string
 *   config.cors            server/index.ts          cors({ origin: true, credentials: true })
 *   xss.dangerous-html     components/NoteBody.tsx  dangerouslySetInnerHTML with note HTML
 *   secret.client-exposed  lib/billing.ts           process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEMO_LABEL = "demo/notes-api";
export const DEMO_AUTHOR = { name: "Demo Developer", email: "demo@example.com" };

/** Deterministic random-looking string (xorshift32), same idea as the test helpers. */
function seeded(n: number, seed: number): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let x = (seed * 2654435761) >>> 0 || 1;
  let out = "";
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out += alphabet[x % alphabet.length];
  }
  return out;
}

/** The fake Stripe live key committed in commit 3. Obviously fake body, still matches the pattern. */
export function demoStripeKey(): string {
  return "sk" + "_live_" + "SHIPCHECKDEMO" + seeded(20, 2026);
}

/** The JWT signing secret hardcoded in server/auth.ts. */
export const DEMO_JWT_SECRET = "notes-api-jwt-" + "secret-2026";

/** Every secret value the demo repo contains anywhere (files or history), for leak checks. */
export function demoSecrets(): string[] {
  return [demoStripeKey(), DEMO_JWT_SECRET];
}

type Files = Record<string, string | null>;

interface DemoCommit {
  message: string;
  date: string;
  /** path -> content; null deletes the file. */
  files: Files;
}

const PACKAGE_JSON = `{
  "name": "notes-api",
  "version": "0.3.0",
  "private": true,
  "description": "Notes app: Express API with Postgres, plus a small Next.js front end.",
  "scripts": {
    "dev": "concurrently \\"tsx watch server/index.ts\\" \\"next dev -p 3000\\"",
    "server": "tsx server/index.ts",
    "web": "next dev -p 3000",
    "build": "next build",
    "lint": "next lint"
  },
  "dependencies": {
    "cookie-parser": "^1.4.7",
    "cors": "^2.8.5",
    "express": "^4.21.2",
    "jsonwebtoken": "^9.0.2",
    "next": "^15.1.0",
    "pg": "^8.13.1",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "stripe": "^17.4.0"
  },
  "devDependencies": {
    "@types/cookie-parser": "^1.4.8",
    "@types/cors": "^2.8.17",
    "@types/express": "^5.0.0",
    "@types/jsonwebtoken": "^9.0.7",
    "@types/node": "^22.10.2",
    "@types/pg": "^8.11.10",
    "@types/react": "^19.0.2",
    "concurrently": "^9.1.0",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2"
  }
}
`;

const TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "esnext"],
    "module": "esnext",
    "moduleResolution": "bundler",
    "jsx": "preserve",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "noEmit": true,
    "paths": { "@/*": ["./*"] }
  },
  "include": ["**/*.ts", "**/*.tsx"],
  "exclude": ["node_modules"]
}
`;

const GITIGNORE_V1 = `node_modules
.next
dist
*.log
`;

const GITIGNORE_V2 = `node_modules
.next
dist
*.log
.env
.env.local
`;

const README_V1 = `# notes-api

A small notes app: an Express API backed by Postgres and a Next.js front end.

## Run it

\`\`\`bash
npm install
npm run dev
\`\`\`

The API listens on port 4000 and the web app on port 3000.
`;

const README_V2 = `# notes-api

A small notes app: an Express API backed by Postgres and a Next.js front end.
Notes are written in Markdown, rendered to HTML on save, and can be exported as a tarball.

## Setup

1. Copy \`.env.example\` to \`.env\` and fill in the values.
2. Create the database: \`createdb notes && psql notes < schema.sql\`.
3. Install and start both apps:

\`\`\`bash
npm install
npm run dev
\`\`\`

The API listens on port 4000 and the web app on port 3000.

## API

| Method | Path | What it does |
|---|---|---|
| GET | /api/notes | List your notes |
| GET | /api/notes/:id | One note |
| POST | /api/notes | Create a note |
| POST | /api/auth/login | Log in, sets a session cookie |
| GET | /api/stats?days=7 | Notes written per day |
| GET | /api/export?name=work | Download a folder of notes |
| POST | /api/billing/checkout | Start a Stripe checkout |
`;

const SCHEMA_SQL = `CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free'
);

CREATE TABLE notes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  body_html TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

const DB_TS = `import { Pool } from "pg";

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
});
`;

const INDEX_V1 = `import express from "express";
import cookieParser from "cookie-parser";
import { notesRouter } from "./routes/notes";

const app = express();
app.use(express.json());
app.use(cookieParser());

app.use("/api/notes", notesRouter);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(\`notes-api listening on :\${port}\`);
});
`;

const INDEX_V2 = `import express from "express";
import cookieParser from "cookie-parser";
import { notesRouter } from "./routes/notes";
import { billingRouter } from "./routes/billing";

const app = express();
app.use(express.json());
app.use(cookieParser());

app.use("/api/notes", notesRouter);
app.use("/api/billing", billingRouter);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(\`notes-api listening on :\${port}\`);
});
`;

const INDEX_V3 = `import express from "express";
import cookieParser from "cookie-parser";
import { authRouter } from "./routes/auth";
import { notesRouter } from "./routes/notes";
import { billingRouter } from "./routes/billing";
import { requireUser } from "./auth";

const app = express();
app.use(express.json());
app.use(cookieParser());

app.use("/api/auth", authRouter);
app.use("/api/notes", requireUser, notesRouter);
app.use("/api/billing", requireUser, billingRouter);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(\`notes-api listening on :\${port}\`);
});
`;

const INDEX_V4 = `import express from "express";
import cookieParser from "cookie-parser";
import { authRouter } from "./routes/auth";
import { notesRouter } from "./routes/notes";
import { billingRouter } from "./routes/billing";
import { statsRouter } from "./routes/stats";
import { exportRouter } from "./routes/export";
import { requireUser } from "./auth";

const app = express();
app.use(express.json());
app.use(cookieParser());

app.use("/api/auth", authRouter);
app.use("/api/notes", requireUser, notesRouter);
app.use("/api/billing", requireUser, billingRouter);
app.use("/api/stats", requireUser, statsRouter);
app.use("/api/export", requireUser, exportRouter);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(\`notes-api listening on :\${port}\`);
});
`;

const INDEX_V5 = `import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { authRouter } from "./routes/auth";
import { notesRouter } from "./routes/notes";
import { billingRouter } from "./routes/billing";
import { statsRouter } from "./routes/stats";
import { exportRouter } from "./routes/export";
import { requireUser } from "./auth";

const app = express();

// The Next.js app runs on another port in dev and on Vercel in prod,
// so let it call the API with the session cookie.
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.use("/api/auth", authRouter);
app.use("/api/notes", requireUser, notesRouter);
app.use("/api/billing", requireUser, billingRouter);
app.use("/api/stats", requireUser, statsRouter);
app.use("/api/export", requireUser, exportRouter);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(\`notes-api listening on :\${port}\`);
});
`;

const NOTES_V1 = `import { Router } from "express";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const notesRouter = Router();

notesRouter.get("/", async (_req, res) => {
  const { rows } = await pool.query("SELECT id, title, created_at FROM notes ORDER BY created_at DESC LIMIT 50");
  res.json(rows);
});

notesRouter.get("/:id", async (req, res) => {
  const id = req.params.id;
  const { rows } = await pool.query(\`SELECT * FROM notes WHERE id = \${id}\`);
  if (rows.length === 0) return res.status(404).json({ error: "Note not found" });
  res.json(rows[0]);
});

notesRouter.post("/", async (req, res) => {
  const { title, bodyHtml } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO notes (user_id, title, body_html) VALUES ($1, $2, $3) RETURNING id",
    [1, title, bodyHtml],
  );
  res.status(201).json({ id: rows[0].id });
});
`;

// After auth lands, notes are scoped to the logged-in user (the SQL bug stays).
const NOTES_V2 = `import { Router } from "express";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const notesRouter = Router();

notesRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, title, created_at FROM notes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
    [res.locals.userId],
  );
  res.json(rows);
});

notesRouter.get("/:id", async (req, res) => {
  const id = req.params.id;
  const { rows } = await pool.query(\`SELECT * FROM notes WHERE id = \${id}\`);
  if (rows.length === 0) return res.status(404).json({ error: "Note not found" });
  res.json(rows[0]);
});

notesRouter.post("/", async (req, res) => {
  const { title, bodyHtml } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO notes (user_id, title, body_html) VALUES ($1, $2, $3) RETURNING id",
    [res.locals.userId, title, bodyHtml],
  );
  res.status(201).json({ id: rows[0].id });
});
`;

const BILLING_TS = `import { Router } from "express";
import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string);

export const billingRouter = Router();

billingRouter.post("/checkout", async (req, res) => {
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: process.env.STRIPE_PRICE_PRO, quantity: 1 }],
    success_url: \`\${process.env.APP_URL}/billing/done\`,
    cancel_url: \`\${process.env.APP_URL}/billing\`,
  });
  res.json({ url: session.url });
});
`;

function envV1(stripeKey: string): string {
  return `PORT=4000
APP_URL=http://localhost:3000
DATABASE_URL=postgres://notes:notes@localhost:5432/notes
STRIPE_SECRET_KEY=${stripeKey}
STRIPE_PRICE_PRO=price_pro_monthly
`;
}

const ENV_EXAMPLE = `PORT=4000
APP_URL=http://localhost:3000
DATABASE_URL=postgres://notes:notes@localhost:5432/notes
STRIPE_SECRET_KEY=
STRIPE_PRICE_PRO=
NEXT_PUBLIC_API_URL=http://localhost:4000
`;

const AUTH_TS = `import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

const JWT_SECRET = "${DEMO_JWT_SECRET}";

export function issueToken(userId: number): string {
  return jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: "7d" });
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies.session;
  if (!token) return res.status(401).json({ error: "Not logged in" });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET as string) as { sub: number };
    res.locals.userId = payload.sub;
    next();
  } catch {
    res.status(401).json({ error: "Session expired" });
  }
}
`;

const AUTH_ROUTES_TS = `import { Router } from "express";
import crypto from "node:crypto";
import { pool } from "../db";
import { issueToken } from "../auth";

export const authRouter = Router();

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const test = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(test, "hex"), Buffer.from(hash, "hex"));
}

authRouter.post("/login", async (req, res) => {
  const { email, password } = req.body;
  const { rows } = await pool.query("SELECT id, password_hash FROM users WHERE email = $1", [email]);
  const user = rows[0];
  if (!user || !checkPassword(password, user.password_hash)) {
    return res.status(401).json({ error: "Wrong email or password" });
  }
  res.cookie("session", issueToken(user.id), { httpOnly: true, sameSite: "lax" });
  res.redirect(req.query.next as string);
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie("session");
  res.json({ ok: true });
});
`;

const STATS_TS = `import { Router } from "express";
import { pool } from "../db";

export const statsRouter = Router();

// GET /api/stats?days=7 -> notes written per day for the chart on the dashboard
statsRouter.get("/", async (req, res) => {
  const days = eval(req.query.days as string);
  if (days > 90) return res.status(400).json({ error: "Pick 90 days or fewer" });
  const { rows } = await pool.query(
    "SELECT date_trunc('day', created_at) AS day, count(*) FROM notes WHERE user_id = $1 AND created_at > now() - make_interval(days => $2) GROUP BY 1 ORDER BY 1",
    [res.locals.userId, days],
  );
  res.json(rows);
});
`;

const EXPORT_TS = `import { Router } from "express";
import { exec } from "node:child_process";

export const exportRouter = Router();

// GET /api/export?name=work -> tarball of one notes folder
exportRouter.get("/", (req, res) => {
  const name = req.query.name;
  exec(\`tar -czf exports/\${name}.tar.gz notes/\${name}\`, (err) => {
    if (err) return res.status(500).json({ error: "Export failed" });
    res.download(\`exports/\${name}.tar.gz\`);
  });
});
`;

const LAYOUT_TSX = `import type { ReactNode } from "react";

export const metadata = { title: "Notes", description: "Your notes, anywhere." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;

const API_TS = `const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export interface Note {
  id: number;
  title: string;
  body_html: string;
  created_at: string;
}

export async function getNotes(): Promise<Note[]> {
  const res = await fetch(\`\${API_URL}/api/notes\`, { credentials: "include" });
  if (!res.ok) throw new Error("Could not load notes");
  return res.json();
}

export async function getNote(id: string): Promise<Note> {
  const res = await fetch(\`\${API_URL}/api/notes/\${id}\`, { credentials: "include" });
  if (!res.ok) throw new Error("Could not load the note");
  return res.json();
}
`;

const PAGE_TSX = `"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getNotes, type Note } from "@/lib/api";

export default function HomePage() {
  const [notes, setNotes] = useState<Note[]>([]);

  useEffect(() => {
    getNotes().then(setNotes).catch(() => setNotes([]));
  }, []);

  return (
    <main>
      <h1>Your notes</h1>
      <ul>
        {notes.map((n) => (
          <li key={n.id}>
            <Link href={\`/notes/\${n.id}\`}>{n.title}</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
`;

const NOTE_PAGE_TSX = `"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { NoteBody } from "@/components/NoteBody";
import { getNote, type Note } from "@/lib/api";

export default function NotePage() {
  const { id } = useParams<{ id: string }>();
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    getNote(id).then(setNote);
  }, [id]);

  if (!note) return <p>Loading…</p>;
  return (
    <main>
      <h1>{note.title}</h1>
      <NoteBody note={note} />
    </main>
  );
}
`;

const NOTE_BODY_TSX = `import type { Note } from "@/lib/api";

// Notes are stored as HTML (rendered from Markdown when saved).
export function NoteBody({ note }: { note: Note }) {
  return <article className="prose" dangerouslySetInnerHTML={{ __html: note.body_html }} />;
}
`;

const CLIENT_BILLING_TS = `"use client";

// Used by the upgrade button to create a checkout session straight from the browser.
const stripeKey = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;

export async function startCheckout(priceId: string): Promise<string> {
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${stripeKey}\`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: \`\${window.location.origin}/billing/done\`,
    }),
  });
  const session = await res.json();
  return session.url;
}
`;

const UPGRADE_TSX = `"use client";

import { startCheckout } from "@/lib/billing";

export function UpgradeButton() {
  return (
    <button
      type="button"
      onClick={async () => {
        window.location.href = await startCheckout("price_pro_monthly");
      }}
    >
      Upgrade to Pro
    </button>
  );
}
`;

/** The commit list. Dates are fixed so the SHAs are stable. */
export function demoCommits(): DemoCommit[] {
  const key = demoStripeKey();
  return [
    {
      message: "Initial commit: Express API skeleton",
      date: "2026-10-05T09:12:00+00:00",
      files: {
        "package.json": PACKAGE_JSON,
        "tsconfig.json": TSCONFIG,
        ".gitignore": GITIGNORE_V1,
        "README.md": README_V1,
        "server/index.ts": INDEX_V1.replace('import { notesRouter } from "./routes/notes";\n', "").replace('app.use("/api/notes", notesRouter);\n\n', ""),
      },
    },
    {
      message: "Add notes routes backed by Postgres",
      date: "2026-10-05T14:40:00+00:00",
      files: { "server/index.ts": INDEX_V1, "server/routes/notes.ts": NOTES_V1, "schema.sql": SCHEMA_SQL },
    },
    {
      message: "Add Stripe checkout for the Pro plan",
      date: "2026-10-07T19:03:00+00:00",
      files: { "server/index.ts": INDEX_V2, "server/routes/billing.ts": BILLING_TS, ".env": envV1(key) },
    },
    {
      message: "Add login with JWT session cookie",
      date: "2026-10-09T11:25:00+00:00",
      files: { "server/index.ts": INDEX_V3, "server/db.ts": DB_TS, "server/auth.ts": AUTH_TS, "server/routes/auth.ts": AUTH_ROUTES_TS, "server/routes/notes.ts": NOTES_V2 },
    },
    {
      message: "Add Next.js front end for notes",
      date: "2026-10-12T16:48:00+00:00",
      files: {
        "app/layout.tsx": LAYOUT_TSX,
        "app/page.tsx": PAGE_TSX,
        "app/notes/[id]/page.tsx": NOTE_PAGE_TSX,
        "components/NoteBody.tsx": NOTE_BODY_TSX,
        "lib/api.ts": API_TS,
      },
    },
    {
      message: "Add usage stats and notes export endpoints",
      date: "2026-10-14T10:02:00+00:00",
      files: { "server/index.ts": INDEX_V4, "server/routes/stats.ts": STATS_TS, "server/routes/export.ts": EXPORT_TS },
    },
    {
      message: "Remove .env from the repo",
      date: "2026-10-15T08:31:00+00:00",
      files: { ".env": null, ".gitignore": GITIGNORE_V2, ".env.example": ENV_EXAMPLE },
    },
    {
      message: "Add upgrade button to the web app",
      date: "2026-10-17T21:14:00+00:00",
      files: { "lib/billing.ts": CLIENT_BILLING_TS, "components/UpgradeButton.tsx": UPGRADE_TSX },
    },
    {
      message: "Allow the web app to call the API with cookies (CORS)",
      date: "2026-10-18T13:57:00+00:00",
      files: { "server/index.ts": INDEX_V5 },
    },
    {
      message: "Update README with setup steps and API table",
      date: "2026-10-19T09:45:00+00:00",
      files: { "README.md": README_V2 },
    },
  ];
}

/** A clean environment for git: no global or system config, fixed identity, fixed locale. */
function gitEnv(date: string): NodeJS.ProcessEnv {
  return {
    // Next.js types make NODE_ENV required on ProcessEnv; git ignores it.
    NODE_ENV: "production",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    LC_ALL: "C",
    TZ: "UTC",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: DEMO_AUTHOR.name,
    GIT_AUTHOR_EMAIL: DEMO_AUTHOR.email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: DEMO_AUTHOR.name,
    GIT_COMMITTER_EMAIL: DEMO_AUTHOR.email,
    GIT_COMMITTER_DATE: date,
  };
}

const GIT_FLAGS = ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", "-c", "init.defaultBranch=main"];

function git(dir: string, args: string[], date = "2026-10-05T09:00:00+00:00"): string {
  return execFileSync("git", [...GIT_FLAGS, ...args], { cwd: dir, env: gitEnv(date), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export interface DemoRepo {
  dir: string;
  /** Full SHA of HEAD. */
  head: string;
  /** Short SHA of the commit that added .env with the Stripe key. */
  keyCommit: string;
  /** Short SHA of the commit that deleted it. */
  removeCommit: string;
  commits: number;
}

/** Creates the demo repository in `outDir`, which must not exist or must be empty. */
export function makeDemoRepo(outDir: string): DemoRepo {
  const dir = path.resolve(outDir);
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    throw new Error(`${outDir} is not empty. Pick a new folder so nothing is overwritten.`);
  }
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);

  const commits = demoCommits();
  const shas: string[] = [];
  for (const c of commits) {
    for (const [rel, content] of Object.entries(c.files)) {
      const abs = path.join(dir, rel);
      if (content === null) {
        rmSync(abs, { force: true });
      } else {
        mkdirSync(path.dirname(abs), { recursive: true });
        writeFileSync(abs, content, { mode: 0o644 });
      }
    }
    git(dir, ["add", "-A"], c.date);
    git(dir, ["commit", "-q", "--no-verify", "-m", c.message], c.date);
    shas.push(git(dir, ["rev-parse", "HEAD"]).trim());
  }
  return {
    dir,
    head: shas[shas.length - 1],
    keyCommit: shas[2].slice(0, 7),
    removeCommit: shas[6].slice(0, 7),
    commits: commits.length,
  };
}

function main(): void {
  const out = process.argv[2];
  if (!out || out.startsWith("-")) {
    console.error("Usage: npx tsx scripts/make-demo-repo.ts <outDir>");
    process.exit(2);
  }
  const r = makeDemoRepo(out);
  console.log(`Demo repo ${DEMO_LABEL} written to ${r.dir}`);
  console.log(`${r.commits} commits, HEAD ${r.head.slice(0, 7)}; key added in ${r.keyCommit}, removed in ${r.removeCommit}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
