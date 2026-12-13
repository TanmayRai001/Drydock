/**
 * Shared helpers for the end-to-end tests (tests/e2e/*.e2e.mjs).
 *
 * The tests drive a real Chromium through Playwright against a running server; they build and
 * start nothing themselves. Point them at a server with E2E_BASE_URL (default
 * http://localhost:3000). Use `localhost`, not 127.0.0.1: the dev server refuses cross-origin
 * HMR requests from another host name.
 *
 * Playwright is not a project dependency: it is resolved from the machine (a global install or
 * NODE_PATH), so `npm install` stays small. axe-core is a devDependency.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** @type {typeof import("playwright")} */
let playwright;
try {
  playwright = require("playwright");
} catch {
  throw new Error(
    "Playwright isn't installed. Install it globally (npm i -g playwright && npx playwright install chromium) or put it on NODE_PATH.",
  );
}
export const { chromium } = playwright;

export const BASE = (process.env.E2E_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");

/** Every page of the site, as the tests visit them. */
export const PAGES = [
  { path: "/", name: "landing" },
  { path: "/scan", name: "scan form" },
  { path: "/scan?example=demo", name: "demo report" },
  { path: "/scan?example=nodegoat", name: "NodeGoat report" },
  { path: "/benchmark", name: "benchmark" },
  { path: "/limitations", name: "limitations" },
];

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };

const AXE_SOURCE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

/**
 * Collects console errors, uncaught exceptions and failed same-origin requests for a page.
 * Call before navigating; read `.errors` at the end.
 */
export function watchErrors(page) {
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (r.url().startsWith(BASE) && r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  return { errors };
}

/** Navigates and waits until the page has rendered its real content (not a loading state). */
export async function open(page, path) {
  const res = await page.goto(BASE + path, { waitUntil: "load" });
  if (path.startsWith("/scan?example=")) {
    await page.locator("#score-heading").waitFor({ state: "visible" });
  }
  if (path.startsWith("/scan")) await hydrated(page, "#main");
  return res;
}

/**
 * Waits until React has hydrated the element (it carries React's internal keys). Clicking before
 * that would hit the server-rendered HTML and, for forms, submit natively.
 */
export async function hydrated(page, selector) {
  await page.waitForFunction(
    (sel) => {
      const root = document.querySelector(sel);
      if (!root) return false;
      const probe = root.querySelector("input, button, a") ?? root;
      return Object.keys(probe).some((k) => k.startsWith("__reactFiber") || k.startsWith("__reactProps"));
    },
    selector,
    { timeout: 15_000 },
  );
}

/**
 * Waits for running entrance animations and transitions to finish (looping ones, like a spinner,
 * are ignored), so contrast is measured on the final colours rather than mid-fade.
 */
export async function settle(page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

/**
 * Runs axe-core (WCAG 2.0/2.1/2.2 A and AA plus best practices) and returns the serious and
 * critical violations. The source is evaluated through the DevTools protocol, so the page's CSP
 * does not apply to it and it adds no console noise.
 */
export async function axeViolations(page) {
  await settle(page);
  await page.evaluate(AXE_SOURCE);
  const result = await page.evaluate(async () => {
    const r = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      resultTypes: ["violations"],
    });
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
    }));
  });
  return result.filter((v) => v.impact === "serious" || v.impact === "critical");
}

/** Human-readable list of axe violations for assertion messages. */
export function describeViolations(vs) {
  return vs.map((v) => `${v.impact} ${v.id}: ${v.help}\n    ${v.targets.join("\n    ")}`).join("\n");
}

/**
 * Elements that stick out past the right edge of the viewport. The body clips horizontal
 * overflow (overflow-x: clip), so scrollWidth alone would hide content that is cut off; this
 * checks boxes instead. Anything inside its own horizontal scroller (tables, code, diffs) is fine.
 */
export async function overflowingElements(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = [];
    const scrolls = (el) => {
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "hidden") return true;
      }
      return false;
    };
    const hidden = (el) => {
      for (let a = el; a; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.display === "none" || s.visibility === "hidden" || a.hidden) return true;
        if (s.clip === "rect(0px, 0px, 0px, 0px)" || s.clipPath === "inset(50%)") return true;
      }
      return false;
    };
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right <= vw + 1 && r.left >= -1) continue;
      if (scrolls(el) || hidden(el)) continue;
      const id = el.id ? `#${el.id}` : "";
      const cls = typeof el.className === "string" && el.className ? `.${el.className.split(/\s+/)[0]}` : "";
      out.push(`${el.tagName.toLowerCase()}${id}${cls} (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`);
    }
    return { scrollWidth: document.documentElement.scrollWidth, vw, offenders: out.slice(0, 10) };
  });
}

/** The page's own text: rendered DOM plus every same-origin response body seen so far. */
export function recordBodies(page) {
  const bodies = [];
  page.on("response", async (r) => {
    if (!r.url().startsWith(BASE)) return;
    const type = r.headers()["content-type"] ?? "";
    if (!/text|javascript|json|x-component/.test(type)) return;
    try {
      bodies.push({ url: r.url(), text: await r.text() });
    } catch {
      /* redirects and aborted requests have no body */
    }
  });
  return bodies;
}
