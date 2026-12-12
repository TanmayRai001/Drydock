/**
 * Shared site links. GITHUB_URL is the single place the public repository URL lives; it is a
 * placeholder until that URL is decided. Every "GitHub" link on the site reads this constant.
 */
export const GITHUB_URL = "https://github.com/";

export const NAV_LINKS = [
  { label: "Product", href: "/#product" },
  { label: "How it works", href: "/#how-it-works" },
  { label: "Benchmark", href: "/benchmark" },
  { label: "GitHub", href: GITHUB_URL, external: true },
] as const;
