/** Hero: the first screen. Copy on the left, the live report mock on the right. */
import { AppFrame } from "./AppFrame";
import { ArrowIcon, Button } from "./Button";
import styles from "./Hero.module.css";

export function Hero() {
  return (
    <section className={styles.hero} aria-labelledby="hero-title">
      <div className={styles.ground} aria-hidden="true" />
      <div className={`wrap ${styles.grid}`}>
        <div className={styles.copy}>
          <h1 id="hero-title" className={styles.title} data-enter style={{ "--d": 0 } as React.CSSProperties}>
            A security check for the code your AI wrote and you skimmed.
          </h1>
          <p className={styles.lead} data-enter style={{ "--d": 1 } as React.CSSProperties}>
            Paste a public GitHub repo. Shipcheck runs deterministic rules over your JavaScript and TypeScript, tells
            you in plain English which three things to fix first, and shows a patch only after a re-scan passes.
          </p>
          <p className={styles.fact} data-enter style={{ "--d": 2 } as React.CSSProperties}>
            <span className={styles.factMark} aria-hidden="true">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path d="M2 6.3 4.8 9 10 3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
              </svg>
            </span>
            Reads your last 20 commits for keys you deleted but never rotated.
          </p>
          <div className={styles.actions} data-enter style={{ "--d": 3 } as React.CSSProperties}>
            <Button href="/scan" variant="primary" size="lg" icon={<ArrowIcon />}>
              Scan a repo
            </Button>
            <Button href="/scan?example=demo" variant="secondary" size="lg">
              View an example report
            </Button>
          </div>
          <p className={styles.meta} data-enter style={{ "--d": 4 } as React.CSSProperties}>
            Free and open source. In local mode your code never leaves your machine.
          </p>
        </div>

        <div className={styles.visual} data-enter style={{ "--d": 3 } as React.CSSProperties}>
          <AppFrame />
        </div>
      </div>
    </section>
  );
}

export default Hero;
