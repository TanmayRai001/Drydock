/**
 * Shared site links. GITHUB_URL is the single place the public repository URL lives. It comes from
 * NEXT_PUBLIC_SHIPCHECK_REPO_URL, which must be an https://github.com/<owner>/<repo> URL. Anything
 * else (unset, empty, another host, a file link) leaves GITHUB_URL null, and every "GitHub" link on
 * the site is left out rather than pointing at a placeholder.
 *
 * NEXT_PUBLIC_* values are inlined by `next build`, so set the variable at build time (for Docker:
 * `--build-arg NEXT_PUBLIC_SHIPCHECK_REPO_URL=...`). It must be read as the literal
 * `process.env.NEXT_PUBLIC_SHIPCHECK_REPO_URL` for the inlining to work.
 */
import { parseGitHubUrl } from "@/engine/github-url";

export function repoUrlFrom(raw: string | undefined): string | null {
  if (!raw) return null;
  const parsed = parseGitHubUrl(raw);
  return parsed.ok ? parsed.webUrl : null;
}

export const GITHUB_URL: string | null = repoUrlFrom(process.env.NEXT_PUBLIC_SHIPCHECK_REPO_URL);

export type NavLink = { label: string; href: string; external?: true };

export const NAV_LINKS: readonly NavLink[] = [
  { label: "Product", href: "/#product" },
  { label: "How it works", href: "/#how-it-works" },
  { label: "Benchmark", href: "/benchmark" },
  ...(GITHUB_URL ? [{ label: "GitHub", href: GITHUB_URL, external: true as const }] : []),
];
