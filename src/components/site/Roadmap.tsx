/** Roadmap: what works today (verified marks) and what is next (clearly labelled, not current features). */
import s from "./Section.module.css";
import styles from "./Roadmap.module.css";

const NOW = [
  "Scan of any public GitHub repo",
  "Code rules plus secret detection",
  "Git history hunt, last 20 commits",
  "Score with its deductions explained",
  "Three findings to fix first",
  "Blast radius in plain English",
  "Traced attack paths",
  "Local mode, open source, $0",
];

const NEXT = [
  {
    title: "Verified patches",
    body: "A red and green diff, shown only if a re-scan of the patched code comes back clean.",
  },
  {
    title: "Fix PR",
    body: "Open the verified patch as a pull request, on repos you own.",
  },
  {
    title: "AI explanations",
    body: "Optional, through a local model or your own key. Rules still decide what is a bug.",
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
          <p className={s.lead}>No waitlist and no beta badge. Everything on the left runs now.</p>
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
