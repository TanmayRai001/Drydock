/**
 * Every page: security headers, one h1, no console errors, no serious or critical axe violations,
 * no horizontal overflow on a phone, a working skip link, nav and footer links that resolve, and
 * reduced motion respected. See tests/e2e/helpers.mjs for how to run.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  BASE,
  DESKTOP,
  PAGES,
  PHONE,
  axeViolations,
  chromium,
  describeViolations,
  hydrated,
  open,
  overflowingElements,
  watchErrors,
} from "./helpers.mjs";

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function withPage(opts, fn) {
  const context = await browser.newContext(opts);
  const page = await context.newPage();
  try {
    return await fn(page);
  } finally {
    await context.close();
  }
}

describe("security headers", () => {
  for (const { path, name } of PAGES) {
    it(`${name} (${path}) sends the security headers`, async () => {
      const res = await fetch(BASE + path, { redirect: "manual" });
      assert.equal(res.status, 200);
      const h = res.headers;
      const csp = h.get("content-security-policy") ?? "";
      assert.match(csp, /default-src 'self'/, "CSP default-src");
      assert.match(csp, /frame-ancestors 'none'/, "CSP frame-ancestors");
      assert.match(csp, /object-src 'none'/, "CSP object-src");
      assert.doesNotMatch(csp, /'unsafe-eval'/, "no unsafe-eval in production");
      assert.equal(h.get("x-content-type-options"), "nosniff");
      assert.equal(h.get("x-frame-options"), "DENY");
      assert.equal(h.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.equal(h.get("x-powered-by"), null);
    });
  }
});

describe("every page at 1440 px", () => {
  for (const { path, name } of PAGES) {
    it(`${name}: one h1, no console errors, no serious axe violations`, async () => {
      await withPage({ viewport: DESKTOP }, async (page) => {
        const watch = watchErrors(page);
        await open(page, path);
        assert.equal(await page.locator("h1").count(), 1, "exactly one h1");
        assert.ok((await page.locator("h1").innerText()).trim().length > 0, "h1 has text");
        assert.equal(await page.locator("main#main").count(), 1, "one <main id=main>");
        const violations = await axeViolations(page);
        assert.deepEqual(violations, [], describeViolations(violations));
        assert.deepEqual(watch.errors, []);
      });
    });
  }
});

describe("every page at 390 x 844", () => {
  for (const { path, name } of PAGES) {
    it(`${name}: no horizontal overflow, no serious axe violations`, async () => {
      await withPage({ viewport: PHONE, isMobile: true, hasTouch: true }, async (page) => {
        const watch = watchErrors(page);
        await open(page, path);
        const o = await overflowingElements(page);
        assert.ok(o.scrollWidth <= o.vw, `page scrolls sideways: ${o.scrollWidth} > ${o.vw}`);
        assert.deepEqual(o.offenders, [], "elements past the right edge");
        const violations = await axeViolations(page);
        assert.deepEqual(violations, [], describeViolations(violations));
        assert.deepEqual(watch.errors, []);
      });
    });
  }

  it("the menu opens, moves focus into it, and Escape closes it and returns focus", async () => {
    await withPage({ viewport: PHONE, isMobile: true, hasTouch: true }, async (page) => {
      await open(page, "/");
      await hydrated(page, "header");
      const toggle = page.locator('button[aria-controls="site-menu"]');
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      await page.waitForFunction(() => document.getElementById("site-menu")?.contains(document.activeElement));
      const violations = await axeViolations(page);
      assert.deepEqual(violations, [], describeViolations(violations));
      await page.keyboard.press("Escape");
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.ok(await toggle.evaluate((el) => el === document.activeElement), "focus back on the menu button");
    });
  });
});

describe("skip link", () => {
  for (const { path, name } of PAGES) {
    it(`${name}: first Tab stop, and it moves focus to <main>`, async () => {
      await withPage({ viewport: DESKTOP }, async (page) => {
        await open(page, path);
        await hydrated(page, "body");
        await page.keyboard.press("Tab");
        const first = await page.evaluate(() => ({
          cls: document.activeElement?.className,
          text: document.activeElement?.textContent,
          top: document.activeElement?.getBoundingClientRect().top,
        }));
        assert.equal(first.cls, "skip-link");
        assert.equal(first.text, "Skip to content");
        assert.ok(first.top >= 0, "skip link is on screen when focused");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.activeElement?.id === "main");
        // The next Tab lands inside main, not back in the header.
        await page.keyboard.press("Tab");
        assert.ok(await page.evaluate(() => document.getElementById("main").contains(document.activeElement)));
      });
    });
  }
});

describe("navigation", () => {
  it("every header and footer link resolves, and every #anchor exists", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      await open(page, "/");
      const hrefs = await page.$$eval("header a[href], footer a[href]", (as) => [...new Set(as.map((a) => a.getAttribute("href")))]);
      assert.ok(hrefs.includes("/limitations"), "footer links to /limitations");
      assert.ok(hrefs.includes("/benchmark"));
      const internal = hrefs.filter((h) => h.startsWith("/"));
      assert.ok(internal.length >= 8, `found ${internal.length} internal links`);
      const anchorsByPath = new Map();
      for (const href of internal) {
        const url = new URL(href, BASE);
        const res = await fetch(url.origin + url.pathname + url.search, { redirect: "manual" });
        assert.equal(res.status, 200, href);
        if (url.hash) {
          const key = url.pathname + url.search;
          if (!anchorsByPath.has(key)) anchorsByPath.set(key, []);
          anchorsByPath.get(key).push(url.hash.slice(1));
        }
      }
      for (const [p, ids] of anchorsByPath) {
        await open(page, p);
        for (const id of ids) assert.equal(await page.locator(`[id="${id}"]`).count(), 1, `${p}#${id}`);
      }
      // External links (the GitHub link, when configured) open in a new tab without an opener.
      const external = await page.$$eval("a[target=_blank]", (as) => as.map((a) => a.rel));
      for (const rel of external) assert.match(rel, /noreferrer/);
    });
  });

  it("in-page links on /limitations keep Back and Forward in step with the page", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      await open(page, "/limitations");
      await hydrated(page, "main");
      await page.locator('nav[aria-label="On this page"] a[href="#caps"]').click();
      await page.waitForFunction(() => location.hash === "#caps");
      // Scrolling is smooth when motion is allowed: wait for it to arrive under the sticky nav.
      await page.waitForFunction(() => {
        const top = document.getElementById("caps").getBoundingClientRect().top;
        return top >= 0 && top < 200;
      });
      await page.locator('footer:visible a[href="/benchmark"]').click();
      await page.waitForFunction(() => location.pathname === "/benchmark");
      await page.locator("h1:visible", { hasText: "How often" }).waitFor();
      await page.goBack({ waitUntil: "commit" });
      await page.waitForFunction(() => location.pathname === "/limitations");
      await page.locator("h1:visible", { hasText: "What Shipcheck can't see" }).waitFor({ timeout: 5000 });
    });
  });

  it("client-side navigation works, and the skip link still targets the visible page", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const watch = watchErrors(page);
      // The App Router keeps previously visited pages mounted but hidden (display: none), so the
      // DOM can hold several <main id="main">. Check the skip link lands on the visible one.
      const skipLands = async (h1) => {
        await page.focus(".skip-link");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.activeElement?.id === "main");
        const r = await page.evaluate(() => ({
          visible: document.activeElement.getClientRects().length > 0,
          h1: document.activeElement.querySelector("h1")?.textContent,
        }));
        assert.deepEqual(r, { visible: true, h1 });
      };
      await open(page, "/");
      await hydrated(page, "header");
      await page.locator('header nav[aria-label="Main"] a[href="/benchmark"]').click();
      await page.waitForURL(`${BASE}/benchmark`, { waitUntil: "commit" });
      assert.equal(await page.locator("h1:visible").innerText(), "How often the code rules are right");
      await skipLands("How often the code rules are right");
      await page.locator('footer:visible a[href="/limitations"]').click();
      await page.waitForURL(`${BASE}/limitations`, { waitUntil: "commit" });
      assert.equal(await page.locator("h1:visible").innerText(), "What Shipcheck can't see");
      await skipLands("What Shipcheck can't see");
      // The skip link adds no history entry, so one Back returns to the benchmark, and the page
      // on screen matches the URL (a native #main entry would leave /limitations showing).
      await page.goBack({ waitUntil: "commit" });
      await page.waitForFunction(() => location.pathname === "/benchmark");
      await page.locator("h1:visible", { hasText: "How often" }).waitFor();
      await skipLands("How often the code rules are right");
      await page.locator('header:visible a[href="/"]').first().click();
      await page.waitForURL(`${BASE}/`, { waitUntil: "commit" });
      await page.locator("#hero-title:visible").waitFor();
      await skipLands(await page.locator("h1:visible").textContent());
      assert.deepEqual(watch.errors, []);
    });
  });
});

describe("reduced motion", () => {
  const motionState = (page) =>
    page.evaluate(() => ({
      entering: [...document.querySelectorAll("[data-enter]")].map((el) => getComputedStyle(el).animationName),
      scroll: getComputedStyle(document.documentElement).scrollBehavior,
      replay: [...document.querySelectorAll("button")].some((b) => /replay/i.test(b.textContent ?? "")),
    }));

  it("with motion allowed, the hero enters with an animation (control)", async () => {
    await withPage({ viewport: DESKTOP, reducedMotion: "no-preference" }, async (page) => {
      await open(page, "/");
      const s = await motionState(page);
      assert.ok(s.entering.length > 0, "hero has entrance elements");
      assert.ok(s.entering.every((n) => n !== "none"), s.entering.join(","));
      assert.equal(s.scroll, "smooth");
    });
  });

  it("with reduced motion, nothing animates or smooth-scrolls, and the replay control is not offered", async () => {
    await withPage({ viewport: DESKTOP, reducedMotion: "reduce" }, async (page) => {
      await open(page, "/");
      await hydrated(page, "body");
      await page.locator("#history").scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const s = await motionState(page);
      assert.ok(s.entering.every((n) => n === "none"), s.entering.join(","));
      assert.equal(s.scroll, "auto");
      assert.equal(s.replay, false);
      // No text is left hidden by a transition that never ran (the timeline shows its final state).
      const hidden = await page.$$eval("main *", (els) =>
        els
          .filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
          .filter((el) => {
            for (let a = el; a; a = a.parentElement) if (getComputedStyle(a).opacity === "0") return true;
            return false;
          })
          .map((el) => el.textContent.trim().slice(0, 40)),
      );
      assert.deepEqual(hidden, [], "text stuck at opacity 0");
    });
  });
});
