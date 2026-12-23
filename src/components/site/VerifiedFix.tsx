/**
 * Verified patches: one real red/green diff from the demo repo (demo/notes-api,
 * server/routes/notes.ts, the inject.sql finding) and what the re-scan checked.
 *
 * DIFF is copied from the verified patch the inject.sql fix template produces for the demo repo
 * (the `patch.diff` of the inject.sql finding in src/data/examples/demo.json): the template string
 * becomes a pg `$1` placeholder, and the engine's re-scan reported the finding gone with no new
 * findings. If the demo repo or the template changes, re-run scripts/make-examples.ts and update
 * DIFF to match.
 *
 * Live HTML, no images and no animation (the page's one animated moment is the history
 * timeline). Screen readers get "Removed" / "Added" before each changed line.
 */
import Link from "next/link";
import s from "./Section.module.css";
import styles from "./VerifiedFix.module.css";

type DiffLine = { kind: "ctx" | "del" | "add"; old?: number; new?: number; text: string };

const DIFF: DiffLine[] = [
  { kind: "ctx", old: 15, new: 15, text: "" },
  { kind: "ctx", old: 16, new: 16, text: 'notesRouter.get("/:id", async (req, res) => {' },
  { kind: "ctx", old: 17, new: 17, text: "  const id = req.params.id;" },
  { kind: "del", old: 18, text: "  const { rows } = await pool.query(`SELECT * FROM notes WHERE id = ${id}`);" },
  { kind: "add", new: 18, text: "  const { rows } = await pool.query(`SELECT * FROM notes WHERE id = $1`, [id]);" },
  { kind: "ctx", old: 19, new: 19, text: '  if (rows.length === 0) return res.status(404).json({ error: "Note not found" });' },
  { kind: "ctx", old: 20, new: 20, text: "  res.json(rows[0]);" },
  { kind: "ctx", old: 21, new: 21, text: "});" },
];

const CHECKS = [
  { title: "The patched file still parses", detail: "Babel reads it like any other file" },
  { title: "inject.sql is gone from line 18", detail: "the same rule, run again on the new code" },
  { title: "No new findings from any rule", detail: "a fix that opens another hole is rejected" },
];

const SIGN = { ctx: " ", del: "-", add: "+" } as const;
const SR = { ctx: "", del: "Removed: ", add: "Added: " } as const;

function Check() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2 6.3 4.8 9 10 3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
    </svg>
  );
}

export function VerifiedFix() {
  return (
    <section id="patches" className={s.section} aria-labelledby="patches-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="patches-title" className={s.h2}>
            No patch without a clean <span className={styles.nowrap}>re-scan</span>
          </h2>
          <p className={s.lead}>
            Where a rule has a fix template, Drydock writes the change and runs the rules again on the patched
            file. You see the diff only if the finding is gone and nothing new appeared. Otherwise you get the written
            fix and a prompt for your AI coding tool.
          </p>
        </div>

        <div className={styles.grid}>
          <figure className={styles.diff} aria-labelledby="patches-caption">
            <div className={styles.bar}>
              <span className={styles.file}>server/routes/notes.ts</span>
              <span className={styles.chip}>High</span>
              <span className={styles.rule}>inject.sql</span>
            </div>
            <div className={styles.hunk} aria-hidden="true">
              @@ -15,7 +15,7 @@
            </div>
            <pre className={styles.code}>
              <code>
                {DIFF.map((l, i) => (
                  <span key={i} className={`${styles.line} ${styles[l.kind]}`}>
                    <span className={styles.ln} aria-hidden="true">
                      {l.kind === "add" ? l.new : l.old}
                    </span>
                    <span className={styles.sign} aria-hidden="true">
                      {SIGN[l.kind]}
                    </span>
                    <span className={styles.text}>
                      {SR[l.kind] && <span className="visually-hidden">{SR[l.kind]}</span>}
                      {l.text}
                    </span>
                    {"\n"}
                  </span>
                ))}
              </code>
            </pre>
            <p className={styles.summary}>
              <span className={styles.summaryLabel}>What changed</span>
              The query uses a numbered placeholder, <code>$1</code>. Postgres receives the id separately, so it can
              no longer change the SQL.
            </p>
            <figcaption id="patches-caption" className={styles.foot}>
              <span className={styles.verified}>
                <span className={styles.verifiedMark}>
                  <Check />
                </span>
                Re-scan clean: finding gone
              </span>
              <span className={styles.source}>SQL fix from demo/notes-api, the example repo built to be insecure</span>
            </figcaption>
          </figure>

          <div className={styles.side}>
            <div className={styles.checks}>
              <h3 className={styles.colTitle}>What the re-scan checked</h3>
              <ul role="list" className={styles.checkList}>
                {CHECKS.map((c) => (
                  <li key={c.title}>
                    <span className={styles.checkMark}>
                      <Check />
                    </span>
                    <span>
                      <span className={styles.checkTitle}>{c.title}</span>
                      <span className={styles.checkDetail}>{c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <dl className={styles.then}>
              <div>
                <dt>Fix PR</dt>
                <dd>Send re-scanned patches to a pull request on a repo you own.</dd>
              </div>
              <div>
                <dt>AI explanations, optional</dt>
                <dd>
                  A local model or your own API key can explain a finding and draft a patch. AI patches face the same
                  re-scan, and rules still decide what is a bug.
                </dd>
              </div>
            </dl>

            <Link href="/scan?example=demo" className={`${styles.link} link-draw`}>
              Open the demo report
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

export default VerifiedFix;
