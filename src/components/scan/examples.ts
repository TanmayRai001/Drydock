import type { ScanResult } from "@/engine/types";

/**
 * Stored example reports, loaded on demand (no scanner call). Keyed by the ?example= value.
 * Rebuild them with `npx tsx scripts/make-examples.ts` (see docs/DEMO.md).
 *
 * demo      scripts/make-demo-repo.ts: a small notes app written to be insecure, with a Stripe
 *           key deleted from .env but still in git history. Not a real project or company.
 * nodegoat  OWASP NodeGoat, a deliberately vulnerable Node.js app.
 */
export const EXAMPLES = {
  demo: {
    label: "Example report · Demo app (built to be insecure)",
    load: () => import("@/data/examples/demo.json").then((m) => m.default as unknown as ScanResult),
  },
  nodegoat: {
    label: "Example report · OWASP NodeGoat",
    load: () => import("@/data/examples/nodegoat.json").then((m) => m.default as unknown as ScanResult),
  },
} as const;

export type ExampleId = keyof typeof EXAMPLES;
