"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { SEVERITY_ORDER, type Finding, type ScanResult, type Severity } from "@/engine/types";
import { AiSettings } from "@/components/fix/AiSettings";
import { FixProvider, useFix } from "@/components/fix/FixContext";
import { FixSummary } from "@/components/fix/FixSummary";
import { withAiPatches } from "@/components/fix/lib";
import { FindingItem } from "./FindingItem";
import { SeverityIcon, SeverityTag } from "./Severity";
import { buildMarkdown } from "./markdown";
import { compareScans, summarize, type ScanSummary } from "./history";
import {
  GITHUB_REPO_URL,
  SEVERITY_LABEL,
  commitUrl,
  findingAnchor,
  firstSentence,
  formatDuration,
  plural,
  repoName,
  reportFileName,
  ruleText,
  scoredCounts,
  shortSha,
  sortFindings,
} from "./lib";
import styles from "./report.module.css";

interface Props {
  result: ScanResult;
  /** Set for stored example reports, e.g. "Example report · OWASP NodeGoat". */
  exampleLabel?: string;
  onScanAnother: () => void;
  /** Scans the same repository again; absent for stored examples. */
  onScanAgain?: () => void;
  /** Numbers from the previous scan of this repository in this browser. */
  previous?: ScanSummary | null;
  announce: (message: string) => void;
  headingRef: Ref<HTMLHeadingElement>;
}

export function Report(props: Props) {
  return (
    <FixProvider announce={props.announce}>
      <ReportBody {...props} />
      <AiSettings />
    </FixProvider>
  );
}

function ReportBody({ result: scanned, exampleLabel, onScanAnother, onScanAgain, previous, announce, headingRef }: Props) {
  const { aiPatches } = useFix();
  // Verified AI patches join the exports, the patch download and the pull request.
  const result = useMemo(() => withAiPatches(scanned, aiPatches), [scanned, aiPatches]);
  const name = repoName(result);
  const canOpenPr = !exampleLabel && GITHUB_REPO_URL.test(result.target);
  const commitHref = commitUrl(result);

  return (
    <div className={styles.report}>
      <header className={styles.header}>
        <div className={styles.headMain}>
          {exampleLabel ? (
            <p className={styles.example}>
              <span className={styles.exampleChip}>{exampleLabel}</span>
              <span className={styles.exampleNote}>A stored report of an intentionally vulnerable app. Nothing was scanned just now.</span>
            </p>
          ) : (
            <p className={styles.eyebrow}>Security report</p>
          )}
          <h1 className={styles.title} ref={headingRef} tabIndex={-1}>
            {name}
          </h1>
          <dl className={styles.stats}>
            {result.commit && (
              <div>
                <dt>Commit</dt>
                <dd className={styles.mono}>
                  {commitHref ? (
                    <a href={commitHref} target="_blank" rel="noreferrer noopener">
                      {shortSha(result.commit)}
                      <span className={styles.ext} aria-hidden="true">
                        ↗
                      </span>
                      <span className={styles.srOnly}> (opens GitHub in a new tab)</span>
                    </a>
                  ) : (
                    shortSha(result.commit)
                  )}
                </dd>
              </div>
            )}
            <div>
              <dt>Files scanned</dt>
              <dd>
                {result.stats.filesScanned.toLocaleString("en")}
                {result.stats.filesSkipped > 0 && <span className={styles.dim}> ({result.stats.filesSkipped.toLocaleString("en")} skipped)</span>}
              </dd>
            </div>
            <div>
              <dt>Commits checked</dt>
              <dd>{result.stats.commitsScanned.toLocaleString("en")}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>{formatDuration(result.stats.durationMs)}</dd>
            </div>
          </dl>
        </div>
        <ReportActions result={result} exampleLabel={exampleLabel} onScanAgain={onScanAgain} onScanAnother={onScanAnother} announce={announce} />
      </header>

      {previous && (
        <section className={styles.compare} aria-labelledby="compare-heading">
          <h2 id="compare-heading" className={styles.compareTitle}>
            Since your last scan
          </h2>
          <p>{compareScans(previous, summarize(scanned))}</p>
          {previous.commit && previous.commit === scanned.commit && (
            <p className={styles.compareHint}>
              The code is the same as last time (commit {shortSha(scanned.commit)}). If you opened a pull request, merge it on GitHub, then scan again.
            </p>
          )}
        </section>
      )}

      <ScorePanel result={result}>
        <FixSummary result={result} repoLabel={name} canOpenPr={canOpenPr} fileName={reportFileName(result, "patch")} />
      </ScorePanel>
      <FixFirst result={result} />
      {/* The finding list shows each finding's own patch; AI answers appear inside the finding. */}
      <Findings result={scanned} fixed={fixedIds(result)} announce={announce} />

      {result.notes.length > 0 && (
        <aside className={styles.notes} aria-labelledby="notes-heading">
          <h2 id="notes-heading" className={styles.notesTitle}>
            Notes from the scan
          </h2>
          <ul>
            {result.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- */

function ReportActions({
  result,
  exampleLabel,
  onScanAgain,
  onScanAnother,
  announce,
}: {
  result: ScanResult;
  exampleLabel?: string;
  onScanAgain?: () => void;
  onScanAnother: () => void;
  announce: (m: string) => void;
}) {
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const download = (content: string, type: string, filename: string) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onDownload = () => {
    download(JSON.stringify(result, null, 2), "application/json", reportFileName(result, "json"));
    announce("Report downloaded as JSON.");
  };

  const onCopy = async () => {
    const text = buildMarkdown(result, exampleLabel);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
    if (!ok) download(text, "text/markdown", reportFileName(result, "md"));
    setCopied(ok ? "ok" : "fail");
    announce(ok ? "Report copied to the clipboard as Markdown." : "Clipboard unavailable, so the Markdown report was downloaded instead.");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied("idle"), 2500);
  };

  return (
    <div className={styles.actions}>
      {onScanAgain && (
        <button type="button" className={styles.btn} onClick={onScanAgain}>
          Scan again
        </button>
      )}
      <button type="button" className={styles.btnGhost} onClick={onScanAnother}>
        Scan another repo
      </button>
      <button type="button" className={styles.btn} onClick={onDownload}>
        <DownloadIcon /> Download report
      </button>
      <button type="button" className={styles.btn} onClick={onCopy}>
        <CopyIcon /> {copied === "ok" ? "Copied" : copied === "fail" ? "Downloaded .md" : "Copy as Markdown"}
      </button>
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- */

const GRADE_CLASS: Record<ScanResult["grade"], string> = { A: "gA", B: "gB", C: "gC", D: "gD", F: "gF" };

function ScorePanel({ result, children }: { result: ScanResult; children?: ReactNode }) {
  const counts = scoredCounts(result);
  const total = SEVERITY_ORDER.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const testCount = result.findings.filter((f) => f.inTestCode).length;
  const deducted = result.deductions.reduce((n, d) => n + d.points, 0);
  const consistent = Math.max(0, 100 - deducted) === result.score;
  const summary =
    total === 0
      ? "No scored issues found by these rules."
      : counts.critical > 0
        ? `${plural(counts.critical, "critical issue")} to fix before you ship.`
        : counts.high > 0
          ? `${plural(counts.high, "high-severity issue")} to fix before you ship.`
          : `${plural(total, "issue")} worth a look before you ship.`;
  const breakdown = SEVERITY_ORDER.map((s) => `${counts[s] ?? 0} ${SEVERITY_LABEL[s].toLowerCase()}`).join(", ");

  return (
    <section className={styles.scorePanel} aria-labelledby="score-heading">
      <div className={styles.scoreCol}>
        <h2 id="score-heading" className={styles.panelTitle}>
          Score
        </h2>
        <div className={styles.scoreRow}>
          <p className={styles.score}>
            <span className={styles.scoreNum}>{result.score}</span>
            <span className={styles.scoreOf}>/100</span>
          </p>
          <p className={`${styles.grade} ${styles[GRADE_CLASS[result.grade]]}`}>
            <span className={styles.gradeLabel}>Grade</span>
            <span className={styles.gradeLetter}>{result.grade}</span>
          </p>
        </div>
        <p className={styles.summary}>{summary}</p>

        <h3 className={styles.subTitle}>Severity breakdown</h3>
        <div className={styles.bar} role="img" aria-label={`Severity breakdown: ${breakdown}.`}>
          {total === 0 ? (
            <span className={styles.barEmpty} />
          ) : (
            SEVERITY_ORDER.filter((s) => counts[s] > 0).map((s) => (
              <span key={s} className={`${styles.barSeg} ${styles[`seg_${s}`]}`} style={{ flexGrow: counts[s] }} />
            ))
          )}
        </div>
        <ul className={styles.legend}>
          {SEVERITY_ORDER.map((s) => (
            <li key={s} className={counts[s] ? undefined : styles.zero}>
              <SeverityIcon severity={s} />
              <span className={styles.legendLabel}>{SEVERITY_LABEL[s]}</span>{" "}
              <span className={styles.legendCount}>{counts[s] ?? 0}</span>
            </li>
          ))}
        </ul>
        {testCount > 0 && <p className={styles.fine}>+ {plural(testCount, "finding")} in test code, shown but not scored.</p>}
      </div>

      <div className={styles.calcCol}>
        <h3 className={styles.panelTitle} id="calc-heading">
          How this score was calculated
        </h3>
        <p className={styles.calcIntro}>
          Every repository starts at 100. Each rule that fires takes off points, weighted by severity. Findings in test code
          don&apos;t count.
        </p>
        <table className={styles.calc} aria-labelledby="calc-heading">
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col" className={styles.num}>
                Findings
              </th>
              <th scope="col" className={styles.num}>
                Points
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className={styles.startRow}>
              <th scope="row">Starting score</th>
              <td className={styles.num} />
              <td className={styles.num}>100</td>
            </tr>
            {result.deductions.length === 0 ? (
              <tr>
                <th scope="row" className={styles.dim}>
                  No deductions
                </th>
                <td className={styles.num} />
                <td className={styles.num}>0</td>
              </tr>
            ) : (
              result.deductions.map((d) => (
                <tr key={d.ruleId}>
                  <th scope="row">{d.title}</th>
                  <td className={styles.num}>{d.count}</td>
                  <td className={`${styles.num} ${styles.minus}`}>
                    <span aria-hidden="true">−</span>
                    <span className={styles.srOnly}>minus </span>
                    {d.points}
                  </td>
                </tr>
              ))
            )}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Score</th>
              <td className={styles.num} />
              <td className={`${styles.num} ${styles.final}`}>{result.score}</td>
            </tr>
          </tfoot>
        </table>
        {!consistent && <p className={styles.fine}>The score never drops below 0, and repeated findings of one rule are capped.</p>}
      </div>
      {children}
    </section>
  );
}

/* ----------------------------------------------------------------------------------------- */

/** Ask the findings list to reveal, expand and focus one finding. */
function revealFinding(id: string) {
  window.dispatchEvent(new CustomEvent("drydock:reveal", { detail: id }));
}

function FixFirst({ result }: { result: ScanResult }) {
  const byId = new Map(result.findings.map((f) => [f.id, f]));
  const top = result.topIds.map((id) => byId.get(id)).filter((f): f is Finding => Boolean(f));
  if (!top.length) return null;

  return (
    <section className={styles.fixFirst} aria-labelledby="fix-heading">
      <div className={styles.sectionHead}>
        <h2 id="fix-heading" className={styles.sectionTitle}>
          Fix these first
        </h2>
        <p className={styles.sectionNote}>Ranked by severity, confidence and how easily the code can be reached.</p>
      </div>
      <ol className={styles.cards}>
        {top.map((f, i) => {
          const t = ruleText(f);
          return (
            <li key={f.id} className={`${styles.card} ${styles[`card_${f.severity}`]}`}>
              <div className={styles.cardTop}>
                <span className={styles.rank} aria-hidden="true">
                  {i + 1}
                </span>
                <SeverityTag severity={f.severity} compact />
                {f.confidence === "medium" && <span className={styles.cardBadge}>Needs review</span>}
                {f.patch?.verification?.verified && <span className={styles.fixedBadge}>Re-scanned fix</span>}
              </div>
              <h3 className={styles.cardTitle}>{f.title}</h3>
              <p className={styles.cardLoc}>
                {f.file}:{f.line}
              </p>
              <p className={styles.cardBlast}>{firstSentence(t.blastRadius)}</p>
              <a
                className={styles.cardLink}
                href={`#${findingAnchor(f.id)}`}
                onClick={(e) => {
                  e.preventDefault();
                  revealFinding(f.id);
                }}
              >
                {f.patch?.verification?.verified ? "See the fix" : "See details and fix"}
                <span className={styles.srOnly}>: {f.title}</span>
                <span aria-hidden="true">→</span>
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/* ----------------------------------------------------------------------------------------- */

function fixedIds(result: ScanResult): ReadonlySet<string> {
  return new Set(result.findings.filter((f) => f.patch?.verification?.verified).map((f) => f.id));
}

function Findings({ result, fixed, announce }: { result: ScanResult; fixed: ReadonlySet<string>; announce: (m: string) => void }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [sevFilter, setSevFilter] = useState<Set<Severity>>(() => new Set());
  const [famFilter, setFamFilter] = useState<Set<string>>(() => new Set());
  const [showTests, setShowTests] = useState(false);
  const focusAfterRender = useRef<string | null>(null);

  const all = useMemo(
    () => sortFindings(result.findings).map((f) => ({ f, family: ruleText(f).family })),
    [result.findings],
  );
  const testCount = all.filter((x) => x.f.inTestCode).length;
  const pool = all.filter((x) => showTests || !x.f.inTestCode);
  const families = Array.from(new Set(all.map((x) => x.family))).sort();
  const sevCounts = SEVERITY_ORDER.map((s) => [s, pool.filter((x) => x.f.severity === s).length] as const);
  const famCounts = families.map((fam) => [fam, pool.filter((x) => x.family === fam).length] as const);

  const visible = pool.filter((x) => (sevFilter.size === 0 || sevFilter.has(x.f.severity)) && (famFilter.size === 0 || famFilter.has(x.family)));
  const filtered = sevFilter.size > 0 || famFilter.size > 0;

  // Reveal requests from the "Fix these first" cards.
  useEffect(() => {
    const onReveal = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const target = all.find((x) => x.f.id === id);
      if (!target) return;
      if (target.f.inTestCode) setShowTests(true);
      setSevFilter((s) => (s.size && !s.has(target.f.severity) ? new Set() : s));
      setFamFilter((s) => (s.size && !s.has(target.family) ? new Set() : s));
      setExpanded((s) => new Set(s).add(id));
      focusAfterRender.current = id;
      // Same-tick render may not happen if nothing changed; focus on the next frame either way.
      requestAnimationFrame(() => focusPending());
    };
    const focusPending = () => {
      const id = focusAfterRender.current;
      if (!id) return;
      const btn = document.getElementById(`${findingAnchor(id)}-btn`);
      if (!btn) return;
      focusAfterRender.current = null;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.getElementById(findingAnchor(id))?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      btn.focus({ preventScroll: true });
    };
    window.addEventListener("drydock:reveal", onReveal);
    return () => window.removeEventListener("drydock:reveal", onReveal);
  }, [all]);

  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  function toggleIn<T>(set: Set<T>, v: T): Set<T> {
    const n = new Set(set);
    if (n.has(v)) n.delete(v);
    else n.add(v);
    return n;
  }

  const allExpanded = visible.length > 0 && visible.every((x) => expanded.has(x.f.id));
  const groups = SEVERITY_ORDER.map((s) => [s, visible.filter((x) => x.f.severity === s)] as const).filter(([, l]) => l.length);

  return (
    <section className={styles.findings} aria-labelledby="findings-heading">
      <div className={styles.sectionHead}>
        <h2 id="findings-heading" className={styles.sectionTitle}>
          All findings
        </h2>
        <p className={styles.sectionNote}>
          {plural(all.length - testCount, "finding")}
          {testCount > 0 && ` · ${testCount} in test code`}
        </p>
      </div>

      {all.length === 0 ? (
        <div className={styles.clean}>
          <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
            <circle cx="14" cy="14" r="12.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M8.5 14.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            <h3 className={styles.cleanTitle}>No issues found by these rules</h3>
            <p className={styles.cleanText}>
              Drydock runs a small set of high-precision rules: hardcoded secrets, secrets in recent git history, injection,
              unsafe rendering, weak JWT and session setup, and risky configuration. A clean result means none of those
              patterns matched. It is not a guarantee that the code is secure.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.toolbar}>
            <div className={styles.filterGroup} role="group" aria-labelledby="sev-filter-label">
              <span id="sev-filter-label" className={styles.filterLabel}>
                Severity
              </span>
              <div className={styles.chips}>
                {sevCounts.map(([s, n]) => (
                  <button
                    key={s}
                    type="button"
                    className={styles.chip}
                    aria-pressed={sevFilter.has(s)}
                    disabled={n === 0 && !sevFilter.has(s)}
                    onClick={() => setSevFilter((cur) => toggleIn(cur, s))}
                  >
                    <SeverityIcon severity={s} />
                    {SEVERITY_LABEL[s]}{" "}
                    <span className={styles.chipCount}>{n}</span>
                  </button>
                ))}
              </div>
            </div>
            {families.length > 1 && (
              <div className={styles.filterGroup} role="group" aria-labelledby="fam-filter-label">
                <span id="fam-filter-label" className={styles.filterLabel}>
                  Type
                </span>
                <div className={styles.chips}>
                  {famCounts.map(([fam, n]) => (
                    <button
                      key={fam}
                      type="button"
                      className={styles.chip}
                      aria-pressed={famFilter.has(fam)}
                      disabled={n === 0 && !famFilter.has(fam)}
                      onClick={() => setFamFilter((cur) => toggleIn(cur, fam))}
                    >
                      {fam}{" "}
                      <span className={styles.chipCount}>{n}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className={styles.toolbarEnd}>
              {testCount > 0 && (
                <button
                  type="button"
                  className={styles.switch}
                  aria-pressed={showTests}
                  onClick={() => {
                    setShowTests((v) => !v);
                    announce(showTests ? `Hiding ${plural(testCount, "test-code finding")}.` : `Showing ${plural(testCount, "test-code finding")}.`);
                  }}
                >
                  <span className={styles.switchTrack} aria-hidden="true">
                    <span className={styles.switchThumb} />
                  </span>
                  Show test code ({testCount})
                </button>
              )}
              {filtered && (
                <button
                  type="button"
                  className={styles.textBtn}
                  onClick={() => {
                    setSevFilter(new Set());
                    setFamFilter(new Set());
                  }}
                >
                  Clear filters
                </button>
              )}
              <button
                type="button"
                className={styles.textBtn}
                disabled={visible.length === 0}
                onClick={() => setExpanded(allExpanded ? new Set() : new Set(visible.map((x) => x.f.id)))}
              >
                {allExpanded ? "Collapse all" : "Expand all"}
              </button>
            </div>
          </div>

          <p className={styles.showing} role="status">
            {filtered || showTests
              ? `Showing ${visible.length} of ${pool.length} ${pool.length === 1 ? "finding" : "findings"}${showTests ? ", including test code" : ""}.`
              : `Showing ${plural(visible.length, "finding")}${testCount ? `. ${testCount} in test code hidden` : ""}.`}
          </p>

          {visible.length === 0 ? (
            <p className={styles.noneMatch}>
              {pool.length === 0 ? "Every finding is in test code. Turn on “Show test code” to see them." : "No findings match these filters."}
            </p>
          ) : (
            groups.map(([s, list]) => (
              <div key={s} className={styles.group}>
                <h3 className={styles.groupTitle}>
                  <SeverityIcon severity={s} />
                  {SEVERITY_LABEL[s]}{" "}
                  <span className={styles.groupCount}>{list.length}</span>
                </h3>
                <ul className={styles.list}>
                  {list.map(({ f }) => (
                    <FindingItem key={f.id} finding={f} fixed={fixed.has(f.id)} expanded={expanded.has(f.id)} onToggle={toggle} />
                  ))}
                </ul>
              </div>
            ))
          )}
        </>
      )}
    </section>
  );
}

/* ----------------------------------------------------------------------------------------- */

function DownloadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
