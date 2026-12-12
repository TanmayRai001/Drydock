/** "How it works": the four steps of a scan, plus the benchmark note (anchor #benchmark). */
import Link from "next/link";
import s from "./Section.module.css";
import styles from "./HowItWorks.module.css";

const STEPS = [
  {
    n: "01",
    title: "Clone, never run",
    body: "A shallow clone. Nothing is installed, built or executed.",
    trace: "git clone --depth 20",
  },
  {
    n: "02",
    title: "Detect with rules",
    body: "Deterministic rules and secret patterns. No model guesses.",
    trace: "inject · auth · xss · secrets",
  },
  {
    n: "03",
    title: "Trace the input",
    body: "Follows user input to the dangerous call within one function.",
    trace: "req.query.id → db.query",
  },
  {
    n: "04",
    title: "Rank and explain",
    body: "A score with its math shown, and three fixes first.",
    trace: "41/100 · D · fix 3 first",
  },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" className={s.section} aria-labelledby="how-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="how-title" className={s.h2}>
            How a scan works
          </h2>
          <p className={s.lead}>
            Rules find the bugs, so the same repo gets the same report every time. Your code is read as hostile
            input and never run.
          </p>
        </div>

        <ol role="list" className={styles.steps}>
          {STEPS.map((step) => (
            <li key={step.n} className={styles.step}>
              <span className={styles.n}>{step.n}</span>
              <h3 className={s.h3}>{step.title}</h3>
              <p className={styles.body}>{step.body}</p>
              <code className={styles.trace}>{step.trace}</code>
            </li>
          ))}
        </ol>

        <div id="benchmark" className={styles.bench}>
          <div className={styles.benchMark} aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M3 8.4 6.4 11.5 13 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
            </svg>
          </div>
          <div>
            <h3 className={styles.benchTitle}>Benchmarked against deliberately vulnerable apps</h3>
            <p className={styles.benchBody}>
              Measured on apps built to be broken, like OWASP NodeGoat. A rule that can&apos;t hold its precision
              gets dropped.
            </p>
          </div>
          <Link href="/docs/benchmark" className={`${styles.benchLink} link-draw`}>
            Read the benchmark notes
          </Link>
        </div>
      </div>
    </section>
  );
}

export default HowItWorks;
