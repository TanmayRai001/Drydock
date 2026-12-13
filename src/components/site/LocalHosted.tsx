/** Local or hosted: the privacy story. Same engine, two places to run it. */
import { GITHUB_URL } from "./links";
import s from "./Section.module.css";
import styles from "./LocalHosted.module.css";

export function LocalHosted() {
  return (
    <section id="local" className={s.section} aria-labelledby="local-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="local-title" className={s.h2}>
            Scan here, or keep the code on your laptop
          </h2>
          <p className={s.lead}>
            The same rules run in both places. Hosted is for a quick look at a public repo. Local mode scans any
            folder, private ones included, and your code never leaves your machine.
          </p>
        </div>

        <div className={styles.cards}>
          <article className={styles.card} aria-labelledby="hosted-title">
            <div className={styles.cardHead}>
              <h3 id="hosted-title" className={s.h3}>
                Hosted
              </h3>
              <span className={styles.tag}>public repos</span>
            </div>
            <div className={styles.mock} aria-hidden="true">
              <div className={styles.url}>
                <span className={styles.urlScheme}>https://</span>github.com/pinewood/notes-api
              </div>
              <span className={styles.urlBtn}>Scan</span>
            </div>
            <ul role="list" className={styles.list}>
              <li>Paste a URL, get the report</li>
              <li>Caps on repo size and file count</li>
              <li>No account, no sign-in</li>
            </ul>
          </article>

          <article className={`${styles.card} ${styles.local}`} aria-labelledby="localmode-title">
            <div className={styles.cardHead}>
              <h3 id="localmode-title" className={s.h3}>
                Local
              </h3>
              <span className={`${styles.tag} ${styles.tagOn}`}>private folders</span>
            </div>
            <pre className={styles.term} aria-hidden="true">
              <code>
                <span className={styles.prompt}>~/shipcheck $</span> npm install{"\n"}
                <span className={styles.prompt}>~/shipcheck $</span> npm run scan -- ~/code/my-app{"\n"}
                <span className={styles.ok}>Score 42/100</span>  grade D
              </code>
            </pre>
            <ul role="list" className={styles.list}>
              <li>Scans any folder, private repos too</li>
              <li>Nothing is uploaded anywhere</li>
              <li>Same rules, same report</li>
            </ul>
          </article>
        </div>

        <dl className={styles.facts}>
          <div>
            <dt className="tnum">$0</dt>
            <dd>to use, hosted or local</dd>
          </div>
          <div>
            <dt>Open source</dt>
            <dd>
              read every rule{" "}
              {GITHUB_URL ? (
                <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                  on GitHub
                </a>
              ) : (
                "in the source"
              )}
            </dd>
          </div>
          <div>
            <dt className="tnum">0 lines</dt>
            <dd>of your code executed</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

export default LocalHosted;
