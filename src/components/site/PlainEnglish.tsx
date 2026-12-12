/** Plain English vs. jargon: the same SQL injection, as a typical scanner prints it and as Shipcheck explains it. */
import s from "./Section.module.css";
import styles from "./PlainEnglish.module.css";

export function PlainEnglish() {
  return (
    <section id="plain-english" className={s.section} aria-labelledby="plain-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="plain-title" className={s.h2}>
            Findings written for the person who fixes them
          </h2>
          <p className={s.lead}>
            Every finding leads with its blast radius: what breaks, who can break it, and the line to change. The CWE
            is still there, as a footnote.
          </p>
        </div>

        <div className={styles.compare}>
          <article className={`${styles.pane} ${styles.jargon}`} aria-labelledby="jargon-label">
            <h3 id="jargon-label" className={styles.paneLabel}>
              Typical scanner output
            </h3>
            <pre className={styles.raw}>
              <code>
                <span className={styles.rawSev}>[HIGH]</span> CWE-89{"\n"}
                Improper Neutralization of Special{"\n"}
                Elements used in an SQL Command{"\n"}
                {"\n"}
                <span className={styles.dim}>at</span> src/routes/notes.ts:41:17{"\n"}
                <span className={styles.dim}>rule</span> sqli-taint-flow-002{"\n"}
                <span className={styles.dim}>cvss</span> 9.8 AV:N/AC:L/PR:N/UI:N/S:U{"\n"}
                <span className={styles.dim}>ref</span> owasp-a03-2021{"\n"}
                {"\n"}
                <span className={styles.dim}>msg</span> Untrusted input reaches a query sink{"\n"}
                <span className={styles.dim} /> without neutralization.{"\n"}
                <span className={styles.dim}>conf</span> MEDIUM{"\n"}
                <span className={styles.dim}>fix</span> See remediation guidance.
              </code>
            </pre>
          </article>

          <article className={`${styles.pane} ${styles.plain}`} aria-labelledby="plain-label">
            <h3 id="plain-label" className={styles.paneLabel}>
              <span className={styles.verified} aria-hidden="true" />
              Shipcheck
            </h3>
            <div className={styles.findingHead}>
              <span className={styles.chip}>Critical</span>
              <code className={styles.path}>src/routes/notes.ts:41</code>
            </div>
            <p className={styles.blast}>
              Anyone can read or delete every note in your database by changing the id in the URL.
            </p>
            <p className={styles.why}>
              <code>id</code> comes straight from <code>req.query</code> and is pasted into the SQL string.
            </p>
            <div className={styles.fix}>
              <span className={styles.fixLabel}>How to fix</span>
              <p className={styles.fixText}>Pass the value as a parameter so the driver escapes it.</p>
              <pre>
                <code>db.query(&quot;SELECT * FROM notes WHERE id = $1&quot;, [id])</code>
              </pre>
            </div>
            <p className={styles.foot}>
              <span>CWE-89</span>
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}

export default PlainEnglish;
