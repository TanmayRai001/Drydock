import type { ScanResult } from "@/engine/types";

/** Stored example reports, loaded on demand (no scanner call). Keyed by the ?example= value. */
export const EXAMPLES = {
  nodegoat: {
    label: "Example report · OWASP NodeGoat",
    load: () => import("@/data/examples/nodegoat.json").then((m) => m.default as unknown as ScanResult),
  },
} as const;

export type ExampleId = keyof typeof EXAMPLES;
