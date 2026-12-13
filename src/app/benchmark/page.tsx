import type { Metadata } from "next";
import Link from "next/link";
import { Button, Footer, Nav } from "@/components/site";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Benchmark",
  description:
    "How precise Shipcheck's code rules are on deliberately vulnerable apps and real open-source projects: every finding read by hand, false positives and known misses listed.",
};

/*
 * Every number on this page comes from docs/BENCHMARK.md, where each finding is listed with
 * its verdict. Update both together. Nothing here is estimated or rounded up.
 */

const SUMMARY = [
  { value: "85.3%", label: "precision on vulnerable-app code", detail: "29 of 34 findings were real" },
  { value: "17 of 19", label: "high-confidence findings correct", detail: "89.5%" },
  { value: "12 of 15", label: "medium-confidence findings correct", detail: "80.0%" },
  { value: "5 of 6", label: "accurate on six real projects", detail: "1 false alarm in 6 scored findings" },
];

const RULES: { rule: string; nodegoat: string; dvna: string; juice: string; misses: string }[] = [
  { rule: "inject.sql", nodegoat: "0 / 0", dvna: "1 / 0", juice: "2 / 0", misses: "none known" },
  { rule: "inject.nosql", nodegoat: "1 / 0", dvna: "n/a", juice: "4 / 0", misses: "none known" },
  { rule: "inject.command", nodegoat: "0 / 0", dvna: "1 / 0", juice: "0 / 0", misses: "none known" },
  { rule: "inject.code", nodegoat: "3 / 0", dvna: "1 / 0", juice: "1 / 0", misses: "DVNA mathjs.eval(req.body.eqn); Juice Shop vm.runInContext with user data in the sandbox" },
  { rule: "xss.dangerous-html", nodegoat: "0 / 0", dvna: "0 / 0", juice: "7 / 3", misses: "Angular [innerHTML] bindings in .html templates (templates are not scanned)" },
  { rule: "xss.reflected", nodegoat: "0 / 0", dvna: "0 / 0", juice: "0 / 0", misses: "XSS in server templates (Swig, EJS); a Juice Shop value read from a file" },
  { rule: "redirect.open", nodegoat: "1 / 0", dvna: "1 / 0", juice: "1 / 0", misses: "none known" },
  { rule: "path.traversal", nodegoat: "0 / 0", dvna: "0 / 0", juice: "0 / 2", misses: "Juice Shop null-byte bypass and zip-slip; a DVNA template include" },
  { rule: "auth.jwt", nodegoat: "0 / 0", dvna: "0 / 0", juice: "1 / 0", misses: "Juice Shop \"none\" algorithm acceptance (library behaviour, not visible in a call)" },
  { rule: "config.cors", nodegoat: "0 / 0", dvna: "0 / 0", juice: "1 / 0", misses: "none known" },
  { rule: "crypto.weak-password-hash", nodegoat: "0 / 0", dvna: "0 / 0", juice: "0 / 0", misses: "Juice Shop MD5 helper named hash(data), used for passwords in another file" },
  { rule: "config.insecure-session", nodegoat: "1 / 0", dvna: "2 / 0", juice: "0 / 0", misses: "NodeGoat leaves httpOnly/secure unset (only an explicit false is flagged)" },
];

const PROJECTS: { name: string; findings: number; verdict: string }[] = [
  { name: "umami", findings: 0, verdict: "Next.js and Prisma with a lot of parameterised raw SQL: no findings." },
  { name: "taxonomy", findings: 0, verdict: "Next.js App Router: no findings." },
  { name: "node-express-realworld-example-app", findings: 2, verdict: "Both accurate: a JWT secret with a hardcoded fallback, and a bare cors()." },
  { name: "node-express-boilerplate", findings: 1, verdict: "Accurate: a bare cors()." },
  { name: "documenso", findings: 3, verdict: "A public stats API sends Access-Control-Allow-Origin: * (accurate, and deliberate). False alarm: an admin-written banner rendered as HTML. A mermaid diagram in the docs app is also a false alarm, but docs code is not scored." },
  { name: "node-mysql2", findings: 1, verdict: "Accurate: a benchmark server passes a URL parameter straight into a query." },
];

const REPOS: { repo: string; commit: string; date: string; files: string; time: string }[] = [
  { repo: "OWASP/NodeGoat", commit: "c5cb68a", date: "2023-06-21", files: "44", time: "67 ms" },
  { repo: "appsecco/dvna", commit: "9ba473a", date: "2023-11-08", files: "12", time: "37 ms" },
  { repo: "juice-shop/juice-shop", commit: "9fdb1f8", date: "2026-12-08", files: "652", time: "775 ms" },
  { repo: "umami-software/umami", commit: "71b7be5", date: "2026-12-02", files: "1,546", time: "1,170 ms" },
  { repo: "shadcn-ui/taxonomy", commit: "298a885", date: "2026-04-20", files: "129", time: "138 ms" },
  { repo: "gothinkster/node-express-realworld-example-app", commit: "30b68e1", date: "2024-01-04", files: "38", time: "60 ms" },
  { repo: "hagopj13/node-express-boilerplate", commit: "179ae84", date: "2023-08-12", files: "50", time: "73 ms" },
  { repo: "documenso/documenso", commit: "d95266f", date: "2026-12-11", files: "2,498", time: "2,353 ms" },
  { repo: "sidorares/node-mysql2", commit: "6b5f310", date: "2026-12-10", files: "500", time: "581 ms" },
];

const LIMITS = [
  "Taint is tracked inside one function only. A value checked in one function and used in another is not understood; one miss and both path false positives come from this.",
  "Untraced XSS reports cannot tell app-written HTML from user HTML. On Juice Shop 7 of 10 were real. This is the noisiest rule, so it is medium severity and says medium confidence.",
  "Templates (EJS, Pug, Swig, Handlebars, Angular HTML) are outside the JavaScript syntax tree, so server-side template XSS is missed.",
  "Some rules depend on names: weak password hashing needs a password-like name near the hash call, and SQL detection needs SQL-looking text or a database-looking receiver.",
  "SSRF, XXE, missing access control, CSRF, log injection, ReDoS, prototype pollution and template injection are not attempted, and are not counted as misses.",
  "Only the code rules are measured here. Secret detection and the git history hunt have their own unit tests but no benchmark yet.",
  "The set is small (three vulnerable apps, six real projects), and every verdict was made by one engineer reading the code.",
];

export default function BenchmarkPage() {
  return (
    <>
      <Nav />
      <main id="main" tabIndex={-1} className={styles.main}>
        <div className="wrap">
          <header className={styles.hero}>
            <p className={styles.kicker}>Benchmark</p>
            <h1 className={styles.title}>How often the code rules are right</h1>
            <p className={styles.lead}>
              We ran Shipcheck&apos;s code rules on three apps that are vulnerable on purpose and six real open-source
              projects, then read the code behind every finding by hand. Here is what was right, what was wrong, and what
              was missed.
            </p>
          </header>

          <section aria-labelledby="summary-title" className={styles.block}>
            <h2 id="summary-title" className="visually-hidden">
              Summary
            </h2>
            <ul role="list" className={styles.stats}>
              {SUMMARY.map((s) => (
                <li key={s.label} className={styles.stat}>
                  <span className={`${styles.statValue} tnum`}>{s.value}</span>
                  <span className={styles.statLabel}>{s.label}</span>
                  <span className={styles.statDetail}>{s.detail}</span>
                </li>
              ))}
            </ul>
            <p className={styles.note}>
              Precision is true positives divided by all findings, on app code only. Findings in test code are listed but
              left out, as the product shows them without scoring them. There is no single recall figure, because nobody
              has a complete list of the bugs in these apps; known misses are listed one by one instead.
            </p>
          </section>

          <section aria-labelledby="method-title" className={styles.block}>
            <h2 id="method-title" className={styles.h2}>
              Method
            </h2>
            <ol className={styles.steps}>
              <li>Shallow-cloned each repository. Nothing was installed, built or run from it.</li>
              <li>
                Ran <code>npx tsx scripts/bench-code.ts &lt;dir&gt; --flows</code>, which calls the same{" "}
                <code>analyzeCode</code> function the scanner uses.
              </li>
              <li>
                Read the code behind every finding and marked it a true positive (the pattern exists and an attacker can use
                it) or a false positive (it is not exploitable the way the finding says).
              </li>
              <li>
                Listed the known vulnerabilities inside each rule&apos;s scope that were not reported, using the apps&apos;
                own documentation.
              </li>
            </ol>
          </section>

          <section aria-labelledby="vuln-title" className={styles.block}>
            <h2 id="vuln-title" className={styles.h2}>
              Deliberately vulnerable apps
            </h2>
            <p className={styles.text}>
              True positives / false positives per rule, app code only. 34 findings: 29 real, 5 false.
            </p>
            <div className={styles.tableWrap} role="region" aria-label="Results per rule (table, scrolls sideways)" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Rule</th>
                    <th scope="col">NodeGoat</th>
                    <th scope="col">DVNA</th>
                    <th scope="col">Juice Shop</th>
                    <th scope="col">Known misses in scope</th>
                  </tr>
                </thead>
                <tbody>
                  {RULES.map((r) => (
                    <tr key={r.rule}>
                      <th scope="row">
                        <code>{r.rule}</code>
                      </th>
                      <td className="tnum">{r.nodegoat}</td>
                      <td className="tnum">{r.dvna}</td>
                      <td className="tnum">{r.juice}</td>
                      <td className={styles.misses}>{r.misses}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td className="tnum">6 / 0</td>
                    <td className="tnum">6 / 0</td>
                    <td className="tnum">17 / 5</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className={styles.text}>
              The five false positives: three Juice Shop components that render HTML the app writes itself, and two file
              reads whose key is checked against a known list in another function.
            </p>
          </section>

          <section aria-labelledby="real-title" className={styles.block}>
            <h2 id="real-title" className={styles.h2}>
              Real open-source projects
            </h2>
            <p className={styles.text}>
              These are not meant to be vulnerable, so every finding was checked as a possible false alarm. Six scored
              findings: five accurate, one false alarm.
            </p>
            <div className={styles.tableWrap} role="region" aria-label="Results on real projects (table, scrolls sideways)" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Findings</th>
                    <th scope="col">Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {PROJECTS.map((p) => (
                    <tr key={p.name}>
                      <th scope="row">{p.name}</th>
                      <td className="tnum">{p.findings}</td>
                      <td className={styles.misses}>{p.verdict}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="limits-title" className={styles.block}>
            <h2 id="limits-title" className={styles.h2}>
              Limitations
            </h2>
            <ul className={styles.limits}>
              {LIMITS.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
            <p className={`${styles.text} ${styles.more}`}>
              What the scanner doesn&apos;t see beyond the code rules (file types, git history depth, size and time
              caps, what a verified patch proves) is on the <Link href="/limitations">limitations page</Link>.
            </p>
          </section>

          <section aria-labelledby="repro-title" className={styles.block}>
            <h2 id="repro-title" className={styles.h2}>
              Versions scanned
            </h2>
            <p className={styles.text}>
              To reproduce, clone each repository at the commit below and run{" "}
              <code>npx tsx scripts/bench-code.ts &lt;dir&gt; --flows</code>. Times are for the code rules alone. The full
              write-up, with the verdict for every single finding, is <code>docs/BENCHMARK.md</code> in the repository.
            </p>
            <div className={styles.tableWrap} role="region" aria-label="Repository versions (table, scrolls sideways)" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Repository</th>
                    <th scope="col">Commit</th>
                    <th scope="col">Date</th>
                    <th scope="col">Files analysed</th>
                    <th scope="col">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {REPOS.map((r) => (
                    <tr key={r.repo}>
                      <th scope="row">{r.repo}</th>
                      <td>
                        <code>{r.commit}</code>
                      </td>
                      <td className="tnum">{r.date}</td>
                      <td className="tnum">{r.files}</td>
                      <td className="tnum">{r.time}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className={styles.cta}>
            <Button href="/scan" variant="primary" size="lg">
              Scan a repo
            </Button>
            <Button href="/scan?example=nodegoat" variant="secondary" size="lg">
              See the NodeGoat report
            </Button>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
