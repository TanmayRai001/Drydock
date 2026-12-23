import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button, Footer, Nav } from "@/components/site";
import { SCAN_FACTS as F } from "./facts";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Limitations",
  description:
    "What Drydock does not see: JavaScript and TypeScript only, taint traced inside one function, the last 20 commits of history, hard caps on size and time, and what a clean re-scan does and does not prove.",
};

/*
 * Every claim here is checked against the code: numbers come from ./facts.ts, which
 * tests/limitations/facts.test.ts compares with the engine and API constants. Benchmark figures and
 * examples come from docs/BENCHMARK.md; AI and Fix PR behaviour from docs/AI.md and docs/FIX-PR.md.
 * When the code changes, change this page in the same commit.
 */

const n = (v: number) => v.toLocaleString("en");

const SHORT: { lead: string; rest: string }[] = [
  { lead: "JavaScript and TypeScript only.", rest: "Every other language is not read at all." },
  { lead: "Data flow is traced inside one function.", rest: "Input that passes through a helper or another file is not followed." },
  { lead: `Git history means the last ${F.historyCommits} commits`, rest: "of the default branch. Older commits and other branches are not read." },
  { lead: "A clean re-scan means the finding is gone,", rest: "not that the app still behaves the same. Review and test every patch." },
  { lead: "A clean report means these rules found nothing.", rest: "It does not mean the code is secure." },
];

const TOC = [
  { id: "languages", label: "Languages and files" },
  { id: "code-rules", label: "What the code rules can't follow" },
  { id: "not-checked", label: "What isn't checked at all" },
  { id: "secrets", label: "Secrets and git history" },
  { id: "caps", label: "Size and time limits" },
  { id: "patches", label: "Patches and the re-scan" },
  { id: "ai", label: "The optional AI" },
  { id: "fix-pr", label: "Fix PR" },
  { id: "hosted", label: "Hosted and local" },
  { id: "measured", label: "How well it's measured" },
];

const CAPS: { limit: string; value: string; reached: string }[] = [
  {
    limit: "Repository size on disk, .git included",
    value: `${F.cloneMaxMB} MB`,
    reached: "The scan stops with “Repository too large”.",
  },
  {
    limit: "Files in the repository",
    value: n(F.maxTreeEntries),
    reached: "The scan stops with “Repository too large”, before any file is written to disk.",
  },
  { limit: "Download time", value: `${F.cloneTimeoutS} s`, reached: "The scan stops with a timeout." },
  {
    limit: "Whole hosted scan",
    value: `${F.scanTimeoutS} s`,
    reached: "The scan stops with “The scan timed out”. Nothing partial is shown.",
  },
  {
    limit: "Files read",
    value: `${n(F.maxFiles)} files, ${F.maxTotalMB} MB in total`,
    reached: "The rest are skipped and the report says so. .env and config files are kept first, then app code; tests are dropped first.",
  },
  {
    limit: "One file",
    value: `${F.maxFileKB} KB (config files ${F.maxConfigKB} KB)`,
    reached: "The file is skipped.",
  },
  {
    limit: "One file, for the code rules",
    value: `${F.maxCodeFileKB} KB`,
    reached: "The code rules skip it, as they skip minified-looking files. Its secrets are still checked.",
  },
  {
    limit: "Code rules, all files",
    value: `${F.codeBudgetS} s`,
    reached: "Files not reached by then are not analysed. A note in the report says how many.",
  },
  {
    limit: "Patch generation",
    value: `${F.fixBudgetS} s`,
    reached: "Remaining findings get a fix prompt but no patch, with a note.",
  },
  {
    limit: "Code findings per rule, per file",
    value: `${F.maxPerRulePerFile}`,
    reached: "Further ones in that file are not reported, and that rule gets no patch in that file.",
  },
  {
    limit: "Findings listed",
    value: `${F.maxListedFindings}`,
    reached: "The most important are listed. The score and counts still include all of them.",
  },
  {
    limit: "Hosted scans",
    value: `${F.scansPerWindow} per person, ${F.globalScansPerWindow} in total, per ${F.windowMin} min`,
    reached: "“Too many scans for now”, with the wait time.",
  },
];

/** One limitation: a short bold lead-in, then the detail. */
function Item({ lead, children }: { lead: string; children: ReactNode }) {
  return (
    <li>
      <strong>{lead}</strong> {children}
    </li>
  );
}

function Block({
  id,
  title,
  summary,
  wide = false,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  /** Content spans the full width under the heading (for the table). */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={wide ? `${styles.block} ${styles.wide}` : styles.block}>
      <div className={styles.blockHead}>
        <h2 id={`${id}-title`} className={styles.h2}>
          {title}
        </h2>
        <p className={styles.summary}>{summary}</p>
      </div>
      <div className={styles.blockBody}>{children}</div>
    </section>
  );
}

export default function LimitationsPage() {
  return (
    <>
      <Nav />
      <main id="main" tabIndex={-1} className={styles.main}>
        <div className="wrap">
          <header className={styles.hero}>
            <p className={styles.kicker}>Limitations</p>
            <h1 className={styles.title}>What Drydock can&apos;t see</h1>
            <p className={styles.lead}>
              A security tool that hides its blind spots gives you false confidence. This page lists what Drydock
              doesn&apos;t read, what its rules can&apos;t follow, the hard limits on every scan, and what a
              re-scanned patch does and doesn&apos;t prove. Every number on it comes from the code.
            </p>
          </header>

          <section aria-labelledby="short-title" className={styles.short}>
            <h2 id="short-title" className={styles.shortTitle}>
              The short version
            </h2>
            <ol role="list" className={styles.shortList}>
              {SHORT.map((s, i) => (
                <li key={s.lead}>
                  <span className={styles.shortNum} aria-hidden="true">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <p>
                    <strong>{s.lead}</strong> {s.rest}
                  </p>
                </li>
              ))}
            </ol>
          </section>

          <nav aria-label="On this page" className={styles.toc}>
            <p className={styles.tocTitle} aria-hidden="true">
              On this page
            </p>
            <ul role="list" className={styles.tocList}>
              {TOC.map((t) => (
                <li key={t.id}>
                  {/* Link, not <a>: a native fragment jump adds a history entry the router can't restore. */}
                  <Link className={`${styles.tocLink} link-draw`} href={`#${t.id}`}>
                    {t.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <Block id="languages" title="Languages and files" summary="What gets read, and what is never opened.">
            <ul className={styles.list}>
              <Item lead="JavaScript and TypeScript only.">
                The code rules read <code>.js</code>, <code>.jsx</code>, <code>.ts</code>, <code>.tsx</code>,{" "}
                <code>.mjs</code> and <code>.cjs</code> files. Python, Go, Ruby, PHP and every other language are not read.
                Python is on the roadmap; it is not built.
              </Item>
              <Item lead="Templates and single-file components are not analysed.">
                EJS, Pug, Swig, Handlebars and Angular HTML templates sit outside the JavaScript syntax tree, so XSS
                written in a template is missed. Vue, Svelte and Astro files are not read at all, script blocks
                included.
              </Item>
              <Item lead="Secret detection reads a fixed set of files.">
                Code files, <code>.env</code> files, small JSON, YAML and TOML files (up to {F.maxConfigKB} KB), AI
                assistant instruction files such as <code>CLAUDE.md</code>, <code>AGENTS.md</code> and{" "}
                <code>.cursorrules</code>, <code>.npmrc</code>, Dockerfiles and key files. A key in a README, a shell
                script or a Python file is not found.
              </Item>
              <Item lead="Dependencies and build output are skipped.">
                <code>node_modules</code>, <code>dist</code>, <code>build</code>, <code>.next</code>,{" "}
                <code>vendor</code>, <code>coverage</code> and similar folders, lockfiles, minified files, source maps
                and type declarations. Symlinks are never followed.
              </Item>
              <Item lead="Tests are shown but not scored.">
                Test, fixture and example code is recognised by its path alone. A real route inside a folder named{" "}
                <code>examples</code>, <code>demo</code> or <code>docs</code> is treated as example code and
                doesn&apos;t count toward the score.
              </Item>
            </ul>
          </Block>

          <Block
            id="code-rules"
            title="What the code rules can't follow"
            summary="Rules find bugs by tracing request input to a dangerous call. The tracing is deliberately narrow."
          >
            <ul className={styles.list}>
              <Item lead="Taint is traced inside one function.">
                If request data enters in a route handler and reaches a query inside a helper, a service or a
                data-access file, the link is not seen. Some rules still report the dangerous call at medium
                confidence without an attack path; others report nothing. Nothing is traced across files.
              </Item>
              <Item lead="Checks in another function are invisible too.">
                A value validated in one function and used in another still looks unchecked. Two of the five false
                positives on Juice Shop come from this.
              </Item>
              <Item lead="Input is recognised from a known list of places.">
                Express-style request objects (<code>req.query</code>, <code>req.body</code>, <code>req.params</code>,
                headers, cookies and uploads), Koa&apos;s <code>ctx</code>, AWS Lambda events, Fetch-style{" "}
                <code>Request</code> bodies and URL search params, Next.js page <code>params</code> and{" "}
                <code>searchParams</code>, server action arguments, <code>useParams</code> and{" "}
                <code>useSearchParams</code>, Angular route snapshots, and <code>location.hash</code> /{" "}
                <code>location.search</code> in the browser. GraphQL resolver arguments, tRPC input, WebSocket and
                queue messages, and values read back from your own database are not recognised as attacker input.
              </Item>
              <Item lead="Sanitisers are a list of names.">
                A custom escaping helper Drydock doesn&apos;t know leaves the taint in place, which can be a false
                positive.
              </Item>
              <Item lead="Validation is detected loosely.">
                Passing a value to <code>isX()</code>, <code>validate*()</code>, <code>.test()</code>,{" "}
                <code>.includes()</code> and similar lowers a finding to medium confidence. Whether the check is
                actually correct is not examined.
              </Item>
              <Item lead="Some rules depend on names.">
                Weak password hashing needs a password-like name near the hash call, so an MD5 helper called{" "}
                <code>hash(data)</code> and used for passwords elsewhere is missed. SQL detection needs SQL-looking
                text or a database-looking receiver such as <code>db</code>, <code>pool</code>, <code>knex</code> or{" "}
                <code>sequelize</code>.
              </Item>
              <Item lead="Untraced HTML rendering is the noisiest rule.">
                <code>dangerouslySetInnerHTML</code> with a value that isn&apos;t provably safe is reported at medium
                severity and medium confidence, because the rule can&apos;t tell HTML your app wrote from HTML a user
                wrote. On Juice Shop, 3 of 10 such reports were false alarms.
              </Item>
              <Item lead="Session settings are flagged only when explicitly unsafe.">
                A hardcoded session secret, or <code>httpOnly: false</code> / <code>secure: false</code>, is reported.
                Cookie flags that are simply left unset are not.
              </Item>
            </ul>
          </Block>

          <Block
            id="not-checked"
            title="What isn't checked at all"
            summary="Whole classes of bugs are outside the rule set. None of them are counted as misses in the benchmark."
          >
            <ul className={styles.list}>
              <Item lead="Access control.">
                No rule checks whether a route requires a login, or whether a user may read the record they ask for
                (IDOR). Auth coverage is narrow: JWT signing and verification (hardcoded or fallback secrets,{" "}
                <code>decode</code> without <code>verify</code>, the <code>none</code> algorithm), session middleware
                setup, and fast hashes used for passwords. Auth libraries such as Auth.js, Passport or Clerk, Supabase
                row-level security and Firebase rules are not examined.
              </Item>
              <Item lead="Other bug classes.">
                SSRF, XXE, CSRF, log injection, ReDoS, prototype pollution and server-side template injection are not
                attempted.
              </Item>
              <Item lead="Dependencies and infrastructure.">
                There is no check of your dependencies for known vulnerabilities, and no look at cloud, container or
                deployment configuration.
              </Item>
              <Item lead="Anything that only shows up at run time.">
                Drydock reads code. It never installs, builds or runs it, and it never contacts your deployed site,
                so it can&apos;t see what a running app actually does.
              </Item>
            </ul>
          </Block>

          <Block
            id="secrets"
            title="Secrets and git history"
            summary="Keys are found by pattern, never tested against the provider, and never shown in full."
          >
            <ul className={styles.list}>
              <Item lead={`History means the last ${F.historyCommits} commits.`}>
                Hosted scans download only those commits. A key that was added and removed before them is not seen.
                The command-line scanner takes <code>--depth N</code> to look further back.
              </Item>
              <Item lead="Only the default branch.">
                Other branches, tags, pull requests and forks are not read. A <code>/tree/&lt;branch&gt;</code> link is
                accepted, but the default branch is what gets scanned.
              </Item>
              <Item lead="Only added lines count.">
                A key that is still in the current code is reported once, as a current secret, not again as a history
                finding.
              </Item>
              <Item lead="Secrets are always redacted.">
                The report shows at most the first four characters, then a mask. Drydock never prints a full secret value: not
                in the report, the Markdown export, a fix prompt or an AI request, and not in local mode either.
              </Item>
              <Item lead="Detection is pattern-based.">
                Provider formats (Stripe, AWS, GitHub, OpenAI, Anthropic and others) plus an entropy check for values
                assigned to secret-looking names. A short, low-entropy password in a generic variable can be missed,
                and obvious placeholders are skipped on purpose.
              </Item>
              <Item lead="Drydock can't tell whether a key still works.">
                It never calls the provider. Treat every reported key as leaked.
              </Item>
              <Item lead="No patch for a leaked key, ever.">
                Deleting a key from the code, or even from history, doesn&apos;t un-leak it. Rotate it first; the fix
                prompt says so.
              </Item>
            </ul>
          </Block>

          <Block
            id="caps"
            wide
            title="Size and time limits"
            summary="Scanned code is hostile input, so every scan runs inside hard caps. When one is reached, the report says so."
          >
            <div className={styles.tableWrap} role="region" aria-label="Scan limits (table, scrolls sideways)" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Limit</th>
                    <th scope="col">Value</th>
                    <th scope="col">When it&apos;s reached</th>
                  </tr>
                </thead>
                <tbody>
                  {CAPS.map((c) => (
                    <tr key={c.limit}>
                      <th scope="row">{c.limit}</th>
                      <td className={`${styles.value} tnum`}>{c.value}</td>
                      <td>{c.reached}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Block>

          <Block
            id="patches"
            title="Patches, and what the re-scan proves"
            summary="A re-scanned patch passed three automatic checks. That is useful, and it is less than a test suite."
          >
            <ul className={styles.list}>
              <Item lead="The re-scan makes three checks on the patched code.">
                It still parses, the same rule no longer reports the finding, and no other finding appears. These
                re-run Drydock&apos;s own rules. Nothing is type-checked, built, run or tested.
              </Item>
              <Item lead="It does not mean the app still behaves the same.">
                An earlier version of the open-redirect patch passed all three checks on NodeGoat and still broke its
                &ldquo;Learning Resources&rdquo; link. Drydock now looks for links in the code and page templates that
                a redirect patch would break, and allows or lists them. It can&apos;t see links kept in a database or
                sent by email, and other patches can change behaviour too. Review and test every patch.
              </Item>
              <Item lead="A patch is only as checked as its rule is precise.">
                The path traversal rule accepts any <code>basename(</code> or <code>startsWith(</code> in the function,
                so for those patches the re-scan proves little beyond &ldquo;it parses and adds nothing new&rdquo;.
              </Item>
              <Item lead="Not every finding gets one.">
                A template writes a patch only for code shapes it recognises, and declines when the intent is unclear,
                such as an <code>eval</code> that is the feature, or a redirect that already runs an allow-list. On the
                three benchmark apps, 38 of 81 findings got a shown patch (secret findings included, which never do).
              </Item>
              <Item lead="Some patches are withheld.">
                If the changed line holds a hardcoded secret, the patch isn&apos;t shown, because Drydock never prints
                the secret and the patch couldn&apos;t match the real file.
              </Item>
              <Item lead="Some patches need a new dependency.">
                The unsafe-HTML patch imports DOMPurify (or <code>isomorphic-dompurify</code> for server-rendered apps).
                It won&apos;t build until you install it; the patch&apos;s follow-ups say so.
              </Item>
            </ul>
          </Block>

          <Block
            id="ai"
            title="The optional AI"
            summary="Off by default. When it is on, it explains and drafts; it never decides what is a bug."
          >
            <ul className={styles.list}>
              <Item lead="The model can't add, remove or re-rate findings.">
                The rules decide. The model only rewrites one finding&apos;s explanation and drafts a patch for it.
              </Item>
              <Item lead="Explanations are not verified.">
                They can be wrong. The rule&apos;s own text in the report is the reference.
              </Item>
              <Item lead="AI patches are re-checked on the code region only.">
                The same three checks run on the captured region (the enclosing function or a window of lines, about{" "}
                {F.aiContextKB} KB at most), not the whole file, so an import or a helper elsewhere isn&apos;t there.
                Fix PR re-checks the whole file before committing.
              </Item>
              <Item lead="Scanned code goes into the prompt.">
                Repository text is fenced and the reply is parsed strictly, which reduces prompt injection but
                can&apos;t make a model immune. At worst it produces a bad explanation, or a patch that verification
                drops.
              </Item>
              <Item lead="With your own key, code leaves the server.">
                The finding&apos;s code region, its file path, the rule text and the fix prompt go to the provider you
                chose, under its terms, billed to your account. A local model through Ollama keeps it on your machine.
              </Item>
            </ul>
          </Block>

          <Block id="fix-pr" title="Fix PR" summary="Opens one pull request with the re-scanned patches you pick. Narrow on purpose.">
            <ul className={styles.list}>
              <Item lead="Only repositories your token can push to.">
                There is no forking in this version. Archived repositories are refused. The pull request targets the
                default branch.
              </Item>
              <Item lead="Bounded size.">
                Up to {F.prMaxPatches} patches per pull request. Files over {F.prMaxFileMB} MB, symlinks and submodules
                are refused.
              </Item>
              <Item lead="Stale code stops it.">
                If a patch&apos;s original lines are no longer where the scan saw them and can&apos;t be found exactly
                once elsewhere in the file, nothing is created.
              </Item>
              <Item lead="The server re-checks each file, one file at a time.">
                Every patched file is re-scanned at the base commit before anything is written, within{" "}
                {F.prRecheckS} s. An issue that spans files is outside what that check can prove.
              </Item>
              <Item lead="It is not a test run.">
                Review and test the pull request before merging. Your token is used for that one request and not
                stored.
              </Item>
            </ul>
          </Block>

          <Block id="hosted" title="Hosted and local" summary="Same engine in both places, different reach.">
            <ul className={styles.list}>
              <Item lead="Hosted scans public GitHub repositories only.">
                No private repositories, no GitLab, Bitbucket or self-hosted git, and only <code>https://</code> links.
              </Item>
              <Item lead="Hosted limits are per server.">
                The rate limits ({F.scansPerWindow} scans per person and {F.globalScansPerWindow} in total per{" "}
                {F.windowMin} minutes) are kept in memory, so they reset when the server restarts.
              </Item>
              <Item lead="Local mode reaches private code.">
                <code>npm run scan -- ./my-app</code> scans any folder on your machine, with the same rules and caps;
                it also takes <code>--max-files</code> and <code>--depth</code>. Folder scans from the web form need{" "}
                <code>DRYDOCK_ALLOW_LOCAL=1</code>, which must never be set on a public server.
              </Item>
            </ul>
          </Block>

          <Block
            id="measured"
            title="How well it's measured"
            summary="The benchmark is real and small. Treat its numbers as a first measurement, not a guarantee."
          >
            <ul className={styles.list}>
              <Item lead="Small set, one reviewer.">
                The code rules were run on three deliberately vulnerable apps and six real open-source projects, and
                every verdict was made by one engineer reading the code. Precision on the vulnerable apps was 85.3% (29
                of 34 findings real).
              </Item>
              <Item lead="No recall figure.">
                Nobody has a complete list of the bugs in those apps, so known misses are listed one by one instead.
              </Item>
              <Item lead="Secrets and history aren't benchmarked.">
                They have unit tests, but no measurement on real repositories yet.
              </Item>
              <Item lead="Known misses inside the rules' scope.">
                Template XSS in NodeGoat (Swig) and DVNA (EJS); Angular <code>[innerHTML]</code> bindings; DVNA&apos;s{" "}
                <code>mathjs.eval(req.body.eqn)</code>; Juice Shop&apos;s null-byte file-server bypass and zip-slip
                upload; its acceptance of the <code>none</code> JWT algorithm inside a library; its MD5 password
                helper; and NodeGoat&apos;s session cookie flags left unset.
              </Item>
            </ul>
            <p className={styles.more}>
              Every finding, verdict and miss is on the <Link href="/benchmark">benchmark page</Link>.
            </p>
          </Block>

          <div className={styles.cta}>
            <Button href="/scan" variant="primary" size="lg">
              Scan a repo
            </Button>
            <Button href="/benchmark" variant="secondary" size="lg">
              See the benchmark
            </Button>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
