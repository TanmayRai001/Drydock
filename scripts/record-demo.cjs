// Records the captioned demo video in docs/demo/ (about 72 s, 1280x720, no audio).
//
//   npm run build && npx next start -p 3000      # in one terminal
//   node scripts/record-demo.cjs http://localhost:3000 /tmp/demo-out
//   ffmpeg -i /tmp/demo-out/*.webm -c:v libx264 -crf 26 -pix_fmt yuv420p -movflags +faststart -an docs/demo/shipcheck-demo.mp4
//
// Needs Playwright with Chromium (resolved from a global install or NODE_PATH, as the e2e tests do)
// and network access to github.com for the live NodeGoat scan. Captions are injected into the page.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-expressions -- a standalone CommonJS script */
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || __dirname + '/out';
const W = 1280, H = 720;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });
  const p = await ctx.newPage();
  const wait = ms => p.waitForTimeout(ms);
  async function caption(text) {
    await p.evaluate(t => {
      let el = document.getElementById('__cap');
      if (!el) {
        el = document.createElement('div'); el.id = '__cap';
        el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;max-width:900px;padding:12px 20px;background:rgba(12,13,15,.92);border:1px solid #c8f169;color:#ececec;font:500 19px/1.4 Geist,system-ui,sans-serif;border-radius:6px;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.6);transition:opacity .25s';
        document.body.appendChild(el);
      }
      el.style.opacity = t ? '1' : '0';
      if (t) el.textContent = t;
    }, text);
  }
  async function smoothScrollTo(y, ms = 1200) {
    await p.evaluate(async ([y, ms]) => {
      const s = scrollY, d = y - s, t0 = performance.now();
      await new Promise(r => { function f(t) { const k = Math.min(1, (t - t0) / ms); const e = k < .5 ? 2*k*k : 1 - Math.pow(-2*k+2, 2)/2; scrollTo(0, s + d*e); k < 1 ? requestAnimationFrame(f) : r(); } requestAnimationFrame(f); });
    }, [y, ms]);
  }
  async function scrollToEl(loc, offset = 90, ms = 1200) {
    const y = await loc.evaluate((el, o) => el.getBoundingClientRect().top + scrollY - o, offset);
    await smoothScrollTo(y, ms);
  }

  // 1. Landing
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  await wait(600);
  await caption('Shipcheck: a free security check for JavaScript and TypeScript repos.');
  await wait(3800);
  await caption('Built for code you shipped fast with an AI assistant and only skimmed.');
  await wait(3200);
  await scrollToEl(p.locator('#how-it-works'), 40, 1600);
  await caption('Deterministic rules find the bugs. AI is optional and never decides what is a bug.');
  await wait(4200);

  // 2. Example report
  await caption('');
  await p.goto(BASE + '/scan?example=demo', { waitUntil: 'networkidle' });
  await p.getByText('Fix these first').first().waitFor();
  await wait(500);
  await caption('A demo API, scanned: one score, with the math shown.');
  await wait(3500);
  await scrollToEl(p.locator('section[aria-labelledby="fix-heading"]'), 80, 1200);
  await caption('Three things to fix first, in plain English.');
  await wait(3500);

  // 3. Expand the SQL injection finding
  const sql = p.locator('button[aria-expanded]').filter({ hasText: /SQL/i }).first();
  await scrollToEl(sql, 120, 1200);
  if ((await sql.getAttribute('aria-expanded')) === 'false') await sql.click();
  await wait(500);
  await caption('Each finding: what could happen, and the attack path traced through the code.');
  await wait(2500);
  await smoothScrollTo(await p.evaluate(() => scrollY + 420), 1800);
  await wait(1500);
  const diff = p.locator('figure:has([aria-label="Diff layout"])').locator('visible=true').first();
  if (await diff.count()) { await scrollToEl(diff, 200, 1400); }
  await caption('A patch is shown only after a re-scan proves the finding is gone.');
  await wait(4500);

  // 4. History secret
  const hist = p.locator('button[aria-expanded]').filter({ hasText: /history/i }).first();
  if (await hist.count()) {
    await scrollToEl(hist, 120, 1400);
    if ((await hist.getAttribute('aria-expanded')) === 'false') await hist.click();
    await wait(400);
    await caption('It reads the last 20 commits for keys that were deleted but never rotated.');
    await wait(2500);
    await smoothScrollTo(await p.evaluate(() => scrollY + 380), 1500);
    await caption('Secrets stay redacted. The fix is to rotate the key, not to edit code.');
    await wait(3500);
  }

  // 5. Live scan
  await caption('');
  await p.goto(BASE + '/scan', { waitUntil: 'networkidle' });
  await caption('Now a live scan of a real public repo.');
  const input = p.locator('#repo-url');
  await input.click();
  await input.pressSequentially('https://github.com/OWASP/NodeGoat', { delay: 45 });
  await wait(500);
  await p.keyboard.press('Enter');
  await caption('Cloned safely: no hooks, no symlinks, nothing from the repo is executed.');
  await p.getByText('Fix these first').first().waitFor({ timeout: 120000 });
  await wait(800);
  await caption('Done in seconds. Same report, real findings.');
  await wait(3500);
  await scrollToEl(p.locator('section[aria-labelledby="fix-heading"]'), 80, 1400);
  await wait(2500);

  // 6. Benchmark
  await caption('');
  await p.goto(BASE + '/benchmark', { waitUntil: 'networkidle' });
  await caption('Measured, not claimed: 85.3% precision on three deliberately vulnerable apps.');
  await wait(4000);
  await smoothScrollTo(await p.evaluate(() => scrollY + 600), 1800);
  await caption('Open source, $0 to run, and it works with no AI at all.');
  await wait(4000);
  await caption('');
  await wait(400);
  const v = p.video();
  await ctx.close(); await b.close();
  console.log(await v.path());
})();
