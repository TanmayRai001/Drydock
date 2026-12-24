/**
 * The scan form and the report: stored example reports, expanding findings, verified patch
 * diffs, secret redaction, form validation without a network scan, and a keyboard-only scan
 * (against a mocked /api/scan, so nothing is cloned). See tests/e2e/helpers.mjs for how to run.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { demoSecrets, demoStripeKey } from "../../scripts/make-demo-repo.ts";
import {
  BASE,
  DESKTOP,
  PHONE,
  axeViolations,
  chromium,
  describeViolations,
  hydrated,
  open,
  overflowingElements,
  recordBodies,
  watchErrors,
} from "./helpers.mjs";

const DEMO = JSON.parse(readFileSync(new URL("../../src/data/examples/demo.json", import.meta.url), "utf8"));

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

/** The toggle button of the finding at `file:line`. */
const findingToggle = (page, loc) => page.locator("button[aria-controls$='-body']", { hasText: loc });

describe("demo report (/scan?example=demo)", () => {
  it("shows the score, the three to fix first, and the full list", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const watch = watchErrors(page);
      await open(page, "/scan?example=demo");
      const score = page.locator("section[aria-labelledby='score-heading']");
      assert.match(await score.textContent(), new RegExp(`(?<!\\d)${DEMO.score}\\s*/100`));
      assert.match(await score.textContent(), new RegExp(`Grade\\s*${DEMO.grade}`));
      const fixFirst = page.locator("section[aria-labelledby='fix-heading']");
      assert.equal(await fixFirst.locator("h2").textContent(), "Fix these first");
      assert.equal(await fixFirst.locator("ol > li").count(), DEMO.topIds.length);
      assert.equal(DEMO.topIds.length, 3);
      const scored = DEMO.findings.filter((f) => !f.inTestCode).length;
      assert.equal(await page.locator("section[aria-labelledby='findings-heading'] li[id] > h4 > button").count(), scored);
      assert.deepEqual(watch.errors, []);
    });
  });

  it("expands and collapses a finding", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      await open(page, "/scan?example=demo");
      const btn = findingToggle(page, "server/routes/notes.ts:18");
      const region = page.locator(`#${await btn.getAttribute("aria-controls")}`);
      assert.equal(await btn.getAttribute("aria-expanded"), "false");
      assert.equal(await region.isVisible(), false);
      await btn.click();
      assert.equal(await btn.getAttribute("aria-expanded"), "true");
      assert.equal(await region.isVisible(), true);
      assert.match(await region.textContent(), /What could happen/);
      // Keyboard: Enter on the focused toggle collapses it again.
      await btn.focus();
      await page.keyboard.press("Enter");
      assert.equal(await btn.getAttribute("aria-expanded"), "false");
      assert.equal(await region.isVisible(), false);
    });
  });

  it("shows a verified patch as a diff, with the three checks behind the badge", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      await open(page, "/scan?example=demo");
      const sql = DEMO.findings.find((f) => f.ruleId === "inject.sql");
      assert.ok(sql.patch?.verification?.verified, "the stored SQL finding has a verified patch");
      const btn = findingToggle(page, `${sql.file}:${sql.line}`);
      await btn.click();
      const region = page.locator(`#${await btn.getAttribute("aria-controls")}`);
      assert.match(await region.textContent(), /Re-scanned fix/);
      const diff = region.locator("[role=region][aria-label^='Proposed change to']");
      assert.equal(await diff.count(), 1);
      const text = await diff.textContent();
      assert.ok(text.includes("WHERE id = ${id}"), "old line shown");
      const added = sql.patch.after.split("\n").find((l) => !sql.patch.before.includes(l));
      assert.ok(text.includes(added.trim()), `new line shown: ${added.trim()}`);
      // Layout toggle works.
      const unified = region.getByRole("button", { name: "Unified" });
      await unified.click();
      assert.equal(await unified.getAttribute("aria-pressed"), "true");
      // The badge discloses what the re-scan checked.
      const badge = region.locator("summary", { hasText: "Re-scan clean: finding gone" });
      await badge.click();
      const details = badge.locator("xpath=..");
      assert.equal(await details.evaluate((d) => d.open), true);
      const checks = await details.locator("li").allTextContents();
      assert.equal(checks.length, 3);
      assert.match(checks.join("|"), /Parses: passed.*Finding gone: passed.*No new issues: passed/);
      const violations = await axeViolations(page);
      assert.deepEqual(violations, [], describeViolations(violations));
    });
  });

  it("never puts a full secret in the page, and shows the history key redacted", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const bodies = recordBodies(page);
      await open(page, "/scan?example=demo");
      await page.getByRole("button", { name: "Expand all" }).click();
      await page.waitForFunction(() => document.querySelectorAll("button[aria-controls$='-body'][aria-expanded=true]").length > 0);
      // Open every disclosure that might hold more text (fix prompts, verification details).
      const history = DEMO.findings.find((f) => f.ruleId === "secret.history" && f.evidence.startsWith("sk_l"));
      const region = page.locator(`li[id]:has(button:has-text("${history.file}:${history.line}"))`).first();
      const historyText = await region.textContent();
      assert.match(historyText, /Found in git history/);
      assert.match(historyText, /rotate this key/i);
      assert.ok(historyText.includes("sk_l•"), "redacted key prefix shown");
      const html = await page.content();
      const text = await page.locator("body").textContent();
      await page.waitForLoadState("networkidle");
      for (const secret of demoSecrets()) {
        assert.ok(!html.includes(secret), "full secret in the DOM");
        assert.ok(!text.includes(secret), "full secret in the visible text");
        // No long slice either: a partial key is still a leak.
        for (let i = 0; i + 12 <= secret.length; i += 4) {
          const slice = secret.slice(i, i + 12);
          assert.ok(!html.includes(slice), `12-character slice of a secret in the DOM: ${slice.slice(0, 4)}…`);
        }
        for (const b of bodies) assert.ok(!b.text.includes(secret), `full secret in response ${b.url}`);
      }
      assert.ok(demoStripeKey().startsWith("sk_live_"), "sanity: the secret under test is the Stripe key");
    });
  });

  it("has no serious axe violations or overflow with every finding expanded, at 1440 and 390 px", async () => {
    for (const viewport of [DESKTOP, PHONE]) {
      await withPage({ viewport, isMobile: viewport === PHONE }, async (page) => {
        const watch = watchErrors(page);
        await open(page, "/scan?example=demo");
        await page.getByRole("button", { name: "Expand all" }).click();
        await page.getByRole("button", { name: "Collapse all" }).waitFor();
        const violations = await axeViolations(page);
        assert.deepEqual(violations, [], `${viewport.width}px\n${describeViolations(violations)}`);
        const o = await overflowingElements(page);
        assert.ok(o.scrollWidth <= o.vw, `page scrolls sideways at ${viewport.width}px`);
        assert.deepEqual(o.offenders, [], `elements past the right edge at ${viewport.width}px`);
        assert.deepEqual(watch.errors, []);
      });
    }
  });
});

describe("NodeGoat report (/scan?example=nodegoat)", () => {
  it("renders the stored report", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const watch = watchErrors(page);
      await open(page, "/scan?example=nodegoat");
      assert.match(await page.locator("h1").textContent(), /NodeGoat/i);
      assert.match(await page.locator("section[aria-labelledby='score-heading']").textContent(), /(?<!\d)4\s*\/100/);
      assert.match(await page.locator("section[aria-labelledby='fix-heading']").textContent(), /eval\(\) runs req\.body\.preTax as code/);
      assert.deepEqual(watch.errors, []);
    });
  });
});

describe("scan form", () => {
  it("rejects an invalid URL inline, without calling the scanner", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const scans = [];
      page.on("request", (r) => {
        if (r.url().includes("/api/scan")) scans.push(r.url());
      });
      await open(page, "/scan");
      await hydrated(page, "form");
      const input = page.locator("#repo-url");
      // (http:// and bare owner/repo are accepted on purpose: the form normalises them to https.)
      for (const bad of ["not a url", "https://gitlab.com/owner/repo", "https://github.com/owner", "git@github.com:owner/repo.git"]) {
        await input.fill(bad);
        await page.getByRole("button", { name: "Scan repository" }).click();
        const err = page.locator("#repo-error");
        await err.waitFor({ state: "visible" });
        assert.match(await err.textContent(), /GitHub repository URL/);
        assert.equal(await input.getAttribute("aria-invalid"), "true");
        assert.match((await input.getAttribute("aria-describedby")) ?? "", /repo-error/);
        assert.ok(await input.evaluate((el) => el === document.activeElement), "focus returns to the field");
        assert.equal(new URL(page.url()).search, "", "stayed on /scan");
      }
      await input.fill("");
      await page.getByRole("button", { name: "Scan repository" }).click();
      assert.match(await page.locator("#repo-error").textContent(), /Paste a GitHub repository URL/);
      assert.deepEqual(scans, [], "no request to /api/scan");
    });
  });

  it("can be used with the keyboard alone, start to report", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const watch = watchErrors(page);
      const repo = "https://github.com/octo-org/notes-api";
      const posted = [];
      await page.route(`${BASE}/api/scan`, async (route) => {
        posted.push(route.request().postDataJSON());
        const result = { ...DEMO, target: repo };
        const lines = [
          { type: "progress", stage: "validate" },
          { type: "progress", stage: "clone" },
          { type: "progress", stage: "code" },
          { type: "result", result },
        ];
        await route.fulfill({
          status: 200,
          contentType: "application/x-ndjson; charset=utf-8",
          body: lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
        });
      });
      await open(page, "/scan");
      await hydrated(page, "form");

      // Tab from the top of the page to the URL field.
      const stops = [];
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("Tab");
        const id = await page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim().slice(0, 30));
        stops.push(id);
        if (id === "repo-url") break;
      }
      assert.equal(stops[0], "Skip to content");
      assert.equal(stops.at(-1), "repo-url", `never reached the field: ${stops.join(" > ")}`);

      // A typo first: Enter shows the inline error and keeps focus in the field.
      await page.keyboard.type("github dot com");
      await page.keyboard.press("Enter");
      await page.locator("#repo-error").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "repo-url");

      // Fix it, Tab to the button, press Enter.
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type(repo);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Scan repository");
      await page.keyboard.press("Enter");

      await page.waitForURL((u) => u.searchParams.get("repo") === repo);
      await page.locator("#score-heading").waitFor();
      assert.deepEqual(posted, [{ target: repo }]);

      // Focus moved to the report heading, which shows no focus ring (it isn't a control).
      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        return { tag: el?.tagName, text: el?.textContent, outline: el ? getComputedStyle(el).outlineStyle : null };
      });
      assert.equal(focused.tag, "H1");
      assert.match(focused.text, /notes-api/);
      assert.equal(focused.outline, "none");

      // The next Tab reaches a control, and it does show a ring.
      await page.keyboard.press("Tab");
      const ring = await page.evaluate(() => {
        const el = document.activeElement;
        const s = getComputedStyle(el);
        return { tag: el.tagName, outline: s.outlineStyle, width: s.outlineWidth };
      });
      assert.ok(["A", "BUTTON"].includes(ring.tag), ring.tag);
      assert.equal(ring.outline, "solid");
      assert.equal(ring.width, "2px");

      const violations = await axeViolations(page);
      assert.deepEqual(violations, [], describeViolations(violations));
      assert.deepEqual(watch.errors, []);
    });
  });
});

describe("AI controls follow what the server allows", () => {
  for (const [name, byoKey, shown] of [["offered when your own key is accepted", true, true], ["hidden when the server offers no AI", false, false]]) {
    it(name, async () => {
      await withPage({ viewport: DESKTOP }, async (page) => {
        await page.route("**/api/ai-status", (route) => route.fulfill({ json: { ollama: { enabled: false }, byoKey } }));
        const answered = page.waitForResponse("**/api/ai-status");
        await open(page, "/scan?example=demo");
        await answered;
        await findingToggle(page, "server/routes/notes.ts:18").click();
        const top = page.getByRole("button", { name: /AI explanations/ });
        const perFinding = page.getByRole("button", { name: /Ask AI to explain/ }).filter({ visible: true });
        if (shown) {
          await top.waitFor();
          await perFinding.first().waitFor();
        } else {
          assert.equal(await top.count(), 0);
          assert.equal(await perFinding.count(), 0);
        }
      });
    });
  }
});

describe("scanning the same repository again", () => {
  it("compares with the last scan, even after a reload", async () => {
    await withPage({ viewport: DESKTOP }, async (page) => {
      const target = "https://github.com/acme/app";
      let result = { ...DEMO, target };
      await page.route("**/api/scan", (route) =>
        route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify({ type: "result", result })}\n` }),
      );
      const compare = page.locator("section[aria-labelledby='compare-heading']");
      await open(page, `/scan?repo=${encodeURIComponent(target)}`);
      const again = page.getByRole("button", { name: "Scan again" });
      await again.waitFor();
      assert.equal(await compare.count(), 0, "nothing to compare on the first scan");

      await again.click();
      await compare.waitFor();
      assert.match(await compare.textContent(), /no change[\s\S]*code is the same/);

      result = { ...DEMO, target, commit: "b".repeat(40), score: 100, findings: [], deductions: [], topIds: [] };
      await open(page, `/scan?repo=${encodeURIComponent(target)}`);
      await compare.waitFor();
      assert.match(await compare.textContent(), new RegExp(`Score ${DEMO.score} → 100 \\(up ${100 - DEMO.score}\\)`));
      assert.doesNotMatch(await compare.textContent(), /code is the same/);
    });
  });
});
