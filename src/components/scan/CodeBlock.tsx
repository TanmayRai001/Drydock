import type { SnippetLine } from "@/engine/types";
import a11y from "./a11y.module.css";
import styles from "./code.module.css";

export function CodeBlock({ file, lines }: { file: string; lines: SnippetLine[] }) {
  if (!lines.length) return null;
  const first = lines[0].n;
  const last = lines[lines.length - 1].n;
  const hits = lines.filter((l) => l.hit).map((l) => l.n);
  const label = `Code from ${file}, lines ${first} to ${last}${hits.length ? `, flagged line ${hits.join(", ")}` : ""}`;
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.caption}>
        <span className={styles.path}>{file}</span>
        <span className={styles.range}>
          lines {first}–{last}
        </span>
      </figcaption>
      {/* Scrollable regions must be reachable by keyboard: tabIndex + label. */}
      <div className={styles.scroller} tabIndex={0} role="region" aria-label={label}>
        <pre className={styles.pre}>
          <code className={styles.lines}>
            {lines.map((l) => (
              <span key={l.n} className={l.hit ? `${styles.line} ${styles.hit}` : styles.line}>
                <span className={styles.num} aria-hidden="true">
                  {l.n}
                </span>
                {l.hit && <span className={a11y.srOnly}>{`Flagged line ${l.n}: `}</span>}
                <span className={styles.text}>{l.text || " "}</span>
              </span>
            ))}
          </code>
        </pre>
      </div>
    </figure>
  );
}
