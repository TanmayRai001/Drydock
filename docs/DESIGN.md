# Drydock design notes

The landing page and the shared shell (Nav, Footer, Button, Logo) follow one small system. This file explains it so the /scan app and later pages can stay consistent.

## References

I tried to open linear.app, resend.com, raycast.com and vercel.com from this session. All four failed DNS resolution because the sandbox only allows a fixed set of hosts, so I could not look at any reference live. Everything below comes from what I already know about these sites, and is written down as principles, not copied code, copy, imagery or signature effects.

| Reference | Principle taken |
|---|---|
| Linear | Tight type hierarchy with heavy, tightly tracked headings; one restrained accent; the product UI is the hero rather than an illustration. |
| Vercel | Fine 1px lines and grid structure as the visual language; Geist and Geist Mono as a pairing; black-on-graphite grounds with near-white ink. |
| Raycast | Product chrome rendered with real detail (labels, counts, keyboard-level precision) so the mock reads as software, not a picture of software. |
| Resend | Code fragments as first-class visuals in feature cards; monochrome code with one highlight colour pointing at what matters. |
| x.ai | Confidence through restraint: few elements per screen, big type, lots of dark space, no decoration that has nothing to say. |
| Figma | One section per idea, each section names a thing in its heading, copy is short and concrete. |
| Awwwards-calibre dev-tool sites | One "dealt" moment per page that explains the product (here: the git history timeline) instead of motion everywhere. |

## Palette

All values live in `src/app/globals.css`. Names are a shared contract with the app UI; values can be tuned, names never renamed or removed.

- Ground: graphite with a faint green undertone (`--bg #0a0b0a`, `--bg-raised`, `--surface`, `--surface-2`). Dark grounds suit a tool people run before shipping, often late, and let severity colours carry meaning without competing.
- Lines: `--line`, `--line-strong`, plus the added `--line-soft` for hairlines inside surfaces.
- Ink: `--ink` (headings, key values), `--ink-2` (body), `--muted` (meta). Muted measures 5.7:1 on `--bg`, 5.1:1 on `--surface` and 4.8:1 on `--surface-2`, so it is safe for body-size text on every ground in use.
- Accent: signal chartreuse `--accent #c8f169`. Used only for the primary button, the focus ring and "verified / working now" marks. Chartreuse reads as "go / checked" without borrowing the green of a diff or the red of a finding, and it is not a colour security vendors usually own.
- Severity: `--sev-critical`, `--sev-high`, `--sev-medium`, `--sev-low` with added `-soft` tints. These appear only where something is a finding (chips, the tainted token, the history band). Every severity colour passes 4.5:1 on every ground.
- No violet, lavender or purple anywhere, and no gradients beyond very low-alpha severity tints behind findings.

## Type

- Geist for UI and headings, Geist Mono for code, paths, hashes, labels and numbers that should align. Both loaded through `next/font/google` in `layout.tsx`.
- Headings: weight 600, tracking -0.035em to -0.045em, line-height about 1.0 to 1.06. h1 clamps 40 to 60px; h2 uses `--text-3xl` (36 to 64px); the closing line uses `--text-display`.
- Body: 16 to 18px, line-height 1.55 to 1.6, `--ink-2`.
- Small labels: Geist Mono, 10.5 to 12px, uppercase with 0.06em tracking.
- Scores and counts use tabular numbers (`.tnum` or `font-variant-numeric: tabular-nums`).

## Layout and spacing

- One wrap: `.wrap` gives `max-width: var(--wrap)` plus `var(--gutter)` padding, so every section shares the same left and right edges.
- One section per screen at 1440x900: each `main > section` has `min-height: 100svh` (hero: `100svh - --nav-h`) and holds one idea, h2 first. On phones sections size to their content.
- Section heads are a 7/5 split: h2 left, lead right, aligned to the baseline of the heading block. They stack under 960px.
- Spacing is the 4px scale `--s-1` to `--s-10`. Cards pad 24 to 32px; sections pad by `--nav-h + 32px` on top and 96px below.
- Radius is sharp: `--r-1` 3px (chips, inputs), `--r-2` 6px (buttons, inner cards), `--r-3` 10px (panels, the app frame). Never round pills.
- At most two boxes deep: panel, then card. Chips and code blocks are the only things inside a card.

## Motion

- Hero: enters once on load. `[data-enter]` with `--d` stagger index, 80ms steps, 560ms, transform and opacity only. The app frame rises 18px over 800ms.
- Hover: buttons step up 1px and press to `scale(0.98)` on click; the trailing arrow nudges 2px; nav and footer links draw an underline; the logo mark rotates a few degrees. Feature cards are not links, so they change ground on hover and do not lift.
- The one dealt moment: the history timeline in `#history`. It plays once when 35% of it is in view: the commit line draws, the key is added at `3f9c1a2`, the `.env` deletion appears at `71fe3b9`, then a red band runs from the key commit to HEAD and the "still in history" verdict lands. About three seconds, no loop, no scroll-jacking. A "Replay timeline" button re-runs it.
- Fix UI (`src/components/fix/`): no entrance motion on report content. Hover and press use the same 1px/`scale(0.98)` steps as the site; the split/unified toggle and the AI settings only change colour (`--dur-1`). The Fix PR dialog pops in (`--dur-2`, 8px rise, opacity and a 1% scale); the AI settings sheet slides in from the right (`--dur-3`, 24px); backdrops fade. The only looping motion in the product is the busy spinner while an AI or Fix PR request runs, and it stops when the request ends. All of these are applied only under `prefers-reduced-motion: no-preference`.
- No fade-in-on-scroll for sections, no parallax, tilt, carousels or auto-rotating tabs.
- Reduced motion: the global rule in `globals.css` collapses durations; the entrance keyframes and timeline transitions are only applied under `prefers-reduced-motion: no-preference`. The timeline's server-rendered state is the finished state, so nothing is hidden without JavaScript or with motion off, and the replay button is not offered.

## Accessibility rules

- Skip link is the first tab stop and targets `<main id="main">` on every page.
- Focus ring: 2px `--focus` outline with 2 to 3px offset on every interactive element.
- Landmarks: `header` (Nav), `main`, `footer`; every section is labelled by its h2. Heading levels go h1, h2, h3, h4 without skipping.
- Controls are named by visible text. The repo form has a visible `<label>`. The mobile menu button exposes `aria-expanded` and `aria-controls`, moves focus into the menu, closes on Escape and returns focus to the button.
- Tap targets are at least 44px (buttons, nav links, footer links, the replay control). Buttons go full width under 560px.
- The hero app frame is a `<figure aria-label="Example Drydock report">` with a visually hidden one-paragraph summary; the visual UI is `aria-hidden`, and its fake controls are spans so nothing in the mock takes focus.
- Text contrast is at least 4.5:1 everywhere, measured against the actual grounds (see Palette).

## Shared components

`src/components/site/index.ts` exports `Nav`, `Footer`, `Button`, `ArrowIcon`, `Logo`, `LogoMark`, `AppFrame`, `NAV_LINKS` and `GITHUB_URL`. Props are documented at the top of each file. Nav and Footer use absolute links (`/#product`, `/#how-it-works`, `/benchmark`), so they work from `/scan`.

## Honesty rules for copy

Current features only: repo scan, the rule families plus secret detection, the 20-commit history hunt, score with explained deductions, three to fix first, plain-English blast radius, traced flows, verified patches, Fix PR, optional AI, local mode, open source, free. The Roadmap "Next" column lists only things that are not built (Python support, a GitHub App, a CI check). No customers, testimonials or logos. Benchmark numbers appear only on `/benchmark`, copied from `docs/BENCHMARK.md`. The sample repo `pinewood/notes-api` and its findings are illustrative.

Rules for the fix features:

- "Re-scan clean" (not "verified", see D25) is used only for a patch whose re-scan passed, and the badge's disclosure lists the three checks it means: parses, the finding is gone, no new findings. Never "safe", "secure" or "tested": nothing is run, and the checks don't prove behaviour is kept. Every patch view says to review it.
- An AI patch says it is an AI draft, and its badge says it was re-checked on the captured code region, not the whole file. The Fix PR text says the server re-checked each file at the base commit, because it did.
- The landing diff (`VerifiedFix.tsx`) is the real SQL patch from the demo report, not a mock-up; tests/demo checks that it matches `src/data/examples/demo.json`.
- Leaked keys never get a patch or a "fixed" state: the copy always says to rotate the key, because deleting it from the code doesn't un-leak it.
- AI copy says what leaves the machine ("the finding's code region goes to Anthropic"), names the cost (billed to your account, or $0 locally), and never implies the model finds bugs.
