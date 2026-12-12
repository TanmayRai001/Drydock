/**
 * AppFrame: the hero's live HTML mock of a Shipcheck report for a sample repo.
 * Pure markup + tokens, no images. Screen readers get one summary sentence;
 * the visual UI is aria-hidden so they don't wade through mock chrome.
 * Fake controls are <span>s on purpose: nothing in the mock is focusable.
 *
 * Props: className (placement only).
 */
import { LogoMark } from "./Logo";
import styles from "./AppFrame.module.css";

const SEVERITY = [
  { key: "critical", label: "Critical", n: 2 },
  { key: "high", label: "High", n: 3 },
  { key: "medium", label: "Medium", n: 4 },
  { key: "low", label: "Low", n: 1 },
] as const;

const FIX_FIRST = [
  { sev: "critical", title: "SQL query built from req.query", where: "src/routes/notes.ts:41" },
  { sev: "critical", title: "Stripe live key still in git history", where: ".env @ 3f9c1a2" },
  { sev: "high", title: "DELETE /api/notes/:id has no auth check", where: "src/routes/notes.ts:58" },
] as const;

const SEV_SHORT = { critical: "Crit", high: "High", medium: "Med", low: "Low" } as const;

export function AppFrame({ className }: { className?: string }) {
  return (
    <figure className={`${styles.figure} ${className ?? ""}`} aria-label="Example Shipcheck report">
      <p className="visually-hidden">
        Example report for the sample repo pinewood/notes-api: score 41 of 100, grade D, with 2 critical, 3 high,
        4 medium and 1 low finding. First fix: an SQL query in src/routes/notes.ts built from req.query.id, traced
        from the URL parameter to db.query. Also found: a Stripe live key added to .env in commit 3f9c1a2, removed
        four commits later, still readable in git history.
      </p>

      <div className={styles.frame} aria-hidden="true">
        <div className={styles.top}>
          <div className={styles.crumbs}>
            <LogoMark size={16} />
            <span className={styles.owner}>pinewood</span>
            <span className={styles.slash}>/</span>
            <span className={styles.repo}>notes-api</span>
            <span className={styles.branch}>main · d19f6b0</span>
          </div>
          <div className={styles.topMeta}>
            <span>64 files</span>
            <span className={styles.dot} />
            <span>20 commits read</span>
          </div>
        </div>

        <div className={styles.body}>
          {/* Score */}
          <div className={`${styles.card} ${styles.score}`}>
            <div className={styles.label}>Security score</div>
            <div className={styles.scoreRow}>
              <span className={styles.scoreNum}>41</span>
              <span className={styles.scoreOf}>/100</span>
              <span className={styles.grade}>D</span>
            </div>
            <div className={styles.bar}>
              {SEVERITY.map((s) => (
                <span key={s.key} className={styles[`bg_${s.key}`]} style={{ flexGrow: s.n }} />
              ))}
            </div>
            <ul className={styles.sevList}>
              {SEVERITY.map((s) => (
                <li key={s.key}>
                  <span className={`${styles.sevDot} ${styles[`bg_${s.key}`]}`} />
                  <span className={styles.sevName}>{s.label}</span>
                  <span className={styles.sevN}>{s.n}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Fix these first */}
          <div className={`${styles.card} ${styles.first}`}>
            <div className={styles.cardHead}>
              <span className={styles.label}>Fix these first</span>
              <span className={styles.labelMuted}>3 of 10</span>
            </div>
            <ol className={styles.firstList}>
              {FIX_FIRST.map((f, i) => (
                <li key={f.title} className={i === 0 ? styles.selected : undefined}>
                  <span className={styles.idx}>{i + 1}</span>
                  <span className={`${styles.chip} ${styles[`chip_${f.sev}`]}`}>{SEV_SHORT[f.sev]}</span>
                  <span className={styles.firstText}>
                    <span className={styles.firstTitle}>{f.title}</span>
                    <span className={styles.where}>{f.where}</span>
                  </span>
                </li>
              ))}
            </ol>
            <div className={styles.math}>
              <span className={styles.mathLabel}>Score math</span>
              <span className={styles.mathExpr}>
                100 <i>−</i> 2×18 <i>−</i> 3×6 <i>−</i> 4×1 <i>−</i> 1 <b>= 41</b>
              </span>
            </div>
          </div>

          {/* Finding with traced path */}
          <div className={`${styles.card} ${styles.finding}`}>
            <div className={styles.findingHead}>
              <span className={`${styles.chip} ${styles.chip_critical}`}>Critical</span>
              <span className={styles.findingTitle}>SQL query built from req.query</span>
              <span className={styles.findingPath}>src/routes/notes.ts:41</span>
            </div>
            <p className={styles.blast}>
              <span className={styles.blastLabel}>Blast radius</span>
              Anyone can read or wipe every note in your database by editing the id in the URL.
            </p>
            <div className={styles.pathHead}>
              <span className={styles.label}>Attack path</span>
              <span className={styles.labelMuted}>traced inside getNote()</span>
            </div>
            <ol className={styles.path}>
              <li>
                <span className={styles.kind}>input</span>
                <span className={styles.ln}>39</span>
                <code>
                  <span className={styles.taint}>req.query.id</span>
                  <span className={styles.comment}> {"// from the URL"}</span>
                </code>
              </li>
              <li>
                <span className={styles.kind}>flows</span>
                <span className={styles.ln}>39</span>
                <code>
                  <span className={styles.kw}>const</span> id = <span className={styles.taint}>req.query.id</span>
                </code>
              </li>
              <li className={styles.sink}>
                <span className={styles.kind}>sink</span>
                <span className={styles.ln}>41</span>
                <code>
                  db.query(<span className={styles.str}>`SELECT * FROM notes WHERE id = </span>
                  <span className={styles.taintHot}>${"{id}"}</span>
                  <span className={styles.str}>`</span>)
                </code>
              </li>
            </ol>
            <div className={styles.findingFoot}>
              <span>
                Fix: pass <code>id</code> as a query parameter
              </span>
              <span className={styles.cwe}>CWE-89</span>
            </div>
          </div>

          {/* Git history secret */}
          <div className={`${styles.card} ${styles.secret}`}>
            <span className={styles.keyIcon}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <circle cx="5" cy="8" r="3" stroke="currentColor" strokeWidth="1.4" />
                <path d="M8 8h6.5M12 8v2.5M14.5 8v2" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            </span>
            <div className={styles.secretText}>
              <div className={styles.secretTitle}>
                Stripe live key in <code>.env</code>
                <code className={styles.redacted}>sk_l••••••••</code>
              </div>
              <div className={styles.secretMeta}>
                added in commit <code>3f9c1a2</code>
                <span className={styles.sep}>·</span>removed 4 commits later
                <span className={styles.sep}>·</span>
                <span className={styles.still}>still in history</span>
              </div>
            </div>
            <span className={styles.fakeBtn}>Rotate key</span>
          </div>
        </div>
      </div>
    </figure>
  );
}

export default AppFrame;
