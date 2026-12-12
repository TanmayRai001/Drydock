/** Shared site links. GitHub is a placeholder until the public repository URL is decided. */
export const GITHUB_URL = "https://github.com/";

export const NAV_LINKS = [
  { label: "Product", href: "/#product" },
  { label: "How it works", href: "/#how-it-works" },
  { label: "Benchmark", href: "/#benchmark" },
  { label: "GitHub", href: GITHUB_URL, external: true },
] as const;
