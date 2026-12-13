/** Roadmap: what works today (verified marks) and what is next (clearly labelled, not built yet). */
import Link from "next/link";
import s from "./Section.module.css";
import styles from "./Roadmap.module.css";

const NOW = [
  "Scan of any public GitHub repo",
  "Code rules plus secret detection",
  "Git history hunt, last 20 commits",
  "Score with its math shown, three fixes first",
  "Plain-English blast radius, traced attack paths",
  "Verified patches, re-scanned before they show",
  "Fix PR on repos you can push to",
  "AI explanations, optional: a local model or your own key",
  "Local mode, open source, $0",
];

const NEXT = [
  {
    title: "Python support",
    body: "The same rule families for Flask, Django and FastAPI apps. Today Shipcheck reads JavaScript and TypeScript only.",
  },
  {
    title: "GitHub App",
    body: "Install once on a repo and get a report on every push, without pasting a URL.",
  },
  {
    title: "CI check",
    body: "Run the scan in your pipeline and fail the build on a new critical finding.",
  },
];

export function Roadmap() {
  return (
    <section id="roadmap" className={s.section} aria-labelledby="roadmap-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="roadmap-title" className={s.h2}>
            What works today, and what comes next
          </h2>
          <p className={s.lead}>
            No waitlist and no beta badge. Everything on the left runs now, and what it can&apos;t do is on the{" "}
            <Link href="/limitations">limitations page</Link>.
          </p>
        </div>

        <div className={styles.grid}>
          <div className={styles.now}>
            <h3 className={styles.colTitle}>
              <span className={styles.dotOn} aria-hidden="true" />
              Working now
            </h3>
            <ul role="list" className={styles.nowList}>
              {NOW.map((item) => (
                <li key={item}>
                  <svg className={styles.check} width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M2.5 7.3 5.6 10.2 11.5 3.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
                  </svg>
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div className={styles.next}>
            <h3 className={styles.colTitle}>
              <span className={styles.dotNext} aria-hidden="true" />
              Next
            </h3>
            <ul role="list" className={styles.nextList}>
              {NEXT.map((n) => (
                <li key={n.title} className={styles.nextItem}>
                  <div className={styles.nextHead}>
                    <h4 className={styles.nextTitle}>{n.title}</h4>
                    <span className={styles.nextTag}>Next</span>
                  </div>
                  <p className={styles.nextBody}>{n.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

export default Roadmap;
