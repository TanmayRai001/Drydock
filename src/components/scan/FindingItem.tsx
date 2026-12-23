import type { Finding } from "@/engine/types";
import { FixSection } from "@/components/fix/FixSection";
import { CodeBlock } from "./CodeBlock";
import { FlowChain } from "./FlowChain";
import { SeverityTag } from "./Severity";
import { findingAnchor, formatDate, ruleText, shortSha } from "./lib";
import styles from "./finding.module.css";

interface Props {
  finding: Finding;
  expanded: boolean;
  /** True when a verified patch exists for this finding (its own, or a verified AI patch). */
  fixed?: boolean;
  onToggle: (id: string) => void;
}

export function FindingItem({ finding: f, expanded, fixed = false, onToggle }: Props) {
  const anchor = findingAnchor(f.id);
  const btnId = `${anchor}-btn`;
  const regionId = `${anchor}-body`;
  const flowId = `${anchor}-flow`;
  const t = ruleText(f);

  return (
    <li id={anchor} className={styles.item} data-expanded={expanded || undefined}>
      <h4 className={styles.heading}>
        <button
          type="button"
          id={btnId}
          className={styles.toggle}
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => onToggle(f.id)}
        >
          <SeverityTag severity={f.severity} compact />{" "}
          <span className={styles.titleWrap}>
            <span className={styles.title}>{f.title}</span>{" "}
            <span className={styles.meta}>
              <span className={styles.loc}>
                {f.file}:{f.line}
              </span>{" "}
              {fixed && <span className={`${styles.badge} ${styles.fixed}`}>Re-scanned fix </span>}
              {f.commit && <span className={styles.badge}>Git history </span>}
              {f.confidence === "medium" && <span className={`${styles.badge} ${styles.review}`}>Needs review </span>}
              {f.inTestCode && <span className={styles.badge}>Test code </span>}
            </span>
          </span>
          <svg className={styles.chevron} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </h4>

      <div id={regionId} role="region" aria-labelledby={btnId} className={styles.body} hidden={!expanded}>
        {expanded && (
          <>
            <section className={styles.lead}>
              <h5 className={styles.label}>What could happen</h5>
              <p className={styles.blast}>{t.blastRadius}</p>
            </section>

            {f.commit && (
              <section className={styles.history}>
                <h5 className={styles.label}>Found in git history</h5>
                <p className={styles.commit}>
                  <code>{shortSha(f.commit.sha)}</code>
                  <span className={styles.sep}> · </span>
                  <time dateTime={f.commit.date}>{formatDate(f.commit.date)}</time>
                  <span className={styles.sep}> · </span>
                  <span className={styles.msg}>{f.commit.message}</span>
                </p>
                <p className={styles.rotate}>Deleted later, still readable in git history — rotate this key.</p>
              </section>
            )}

            <div className={styles.cols}>
              <section>
                <h5 className={styles.label}>Why this is unsafe</h5>
                <p className={styles.text}>{t.why}</p>
              </section>
              <section>
                <h5 className={styles.label}>How to fix</h5>
                <p className={styles.text}>{t.fix}</p>
              </section>
            </div>

            {(f.confidence === "medium" || f.inTestCode) && (
              <ul className={styles.notes}>
                {f.confidence === "medium" && (
                  <li>
                    <strong>Needs review.</strong> The pattern matched, but Drydock couldn&apos;t confirm every condition.
                    Check that untrusted input can really reach this line.
                  </li>
                )}
                {f.inTestCode && (
                  <li>
                    <strong>Test code.</strong> This file looks like a test, fixture or example, so it doesn&apos;t count
                    toward the score.
                  </li>
                )}
              </ul>
            )}

            <CodeBlock file={f.file} lines={f.snippet} />

            {f.flow && f.flow.length > 0 && (
              <section className={styles.flow}>
                <div className={styles.flowHead}>
                  <h5 className={styles.label} id={flowId}>
                    Attack path
                  </h5>
                  <span className={styles.traced}>Traced inside one function</span>
                </div>
                <FlowChain steps={f.flow} headingId={flowId} />
              </section>
            )}

            <FixSection finding={f} />

            <dl className={styles.foot}>
              {f.evidence && (
                <div>
                  <dt>Evidence</dt>
                  <dd>
                    <code>{f.evidence}</code>
                  </dd>
                </div>
              )}
              <div>
                <dt>Rule</dt>
                <dd>
                  <code>{f.ruleId}</code>
                  {t.family !== "Other" && <span className={styles.family}> · {t.family}</span>}
                </dd>
              </div>
              {t.cwe && (
                <div>
                  <dt>Reference</dt>
                  <dd>{t.cwe}</dd>
                </div>
              )}
            </dl>
          </>
        )}
      </div>
    </li>
  );
}
