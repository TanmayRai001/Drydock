/**
 * "What it catches": rule families as cards, each with a small real code fragment.
 * Family ids and severities are the engine's own (src/engine/rules/catalog-*.ts), and every
 * fragment is something the rule really reports at that severity.
 */
import type { ReactNode } from "react";
import s from "./Section.module.css";
import styles from "./RuleFamilies.module.css";

type Sev = "critical" | "high" | "medium";

const RULES: { family: string; sev: Sev; title: string; code: ReactNode }[] = [
  {
    family: "inject.sql",
    sev: "high",
    title: "SQL built from request data",
    code: (
      <>
        db.query(<S>`…</S>
        <T>${"{req.query.id}"}</T>
        <S>`</S>)
      </>
    ),
  },
  {
    family: "inject.command",
    sev: "critical",
    title: "Shell commands with user input",
    code: (
      <>
        exec(<S>`convert </S>
        <T>${"{req.body.file}"}</T>
        <S>`</S>)
      </>
    ),
  },
  {
    family: "auth.jwt",
    sev: "high",
    title: "JWTs signed with a secret in the code",
    code: (
      <>
        jwt.sign(user, process.env.JWT_SECRET{"\n"}
        {"  "}|| <T>&quot;dev-secret&quot;</T>)
      </>
    ),
  },
  {
    family: "secret.hardcoded",
    sev: "critical",
    title: "Live keys in source and config",
    code: (
      <>
        <K>new</K> Stripe(<T>&quot;sk_l••••••••&quot;</T>)
      </>
    ),
  },
  {
    family: "secret.client-exposed",
    sev: "high",
    title: "Server secrets sent to the browser",
    code: (
      <>
        <T>NEXT_PUBLIC_</T>SERVICE_ROLE_KEY=
        <S>eyJh••••</S>
      </>
    ),
  },
  {
    family: "config.cors",
    sev: "high",
    title: "Open CORS with credentials",
    code: (
      <>
        cors({"{"} origin: <T>true</T>,{"\n"}
        {"  "}credentials: <K>true</K> {"})"}
      </>
    ),
  },
  {
    family: "xss.dangerous-html",
    sev: "medium",
    title: "User HTML rendered as markup",
    code: (
      <>
        {"<p "}
        <T>dangerouslySetInnerHTML</T>={"\n"}
        {"  {{ __html: bio }} />"}
      </>
    ),
  },
  {
    family: "config.insecure-session",
    sev: "medium",
    title: "Weak session and cookie defaults",
    code: (
      <>
        secret: <T>&quot;keyboard cat&quot;</T>,{"\n"}
        cookie: {"{"} secure: <K>false</K> {"}"}
      </>
    ),
  },
];

function T({ children }: { children: ReactNode }) {
  return <mark className={styles.taint}>{children}</mark>;
}
function K({ children }: { children: ReactNode }) {
  return <span className={styles.kw}>{children}</span>;
}
function S({ children }: { children: ReactNode }) {
  return <span className={styles.str}>{children}</span>;
}

export function RuleFamilies() {
  return (
    <section id="product" className={s.section} aria-labelledby="product-title">
      <div className={`wrap ${s.inner}`}>
        <div className={s.head}>
          <h2 id="product-title" className={s.h2}>
            Rules for the mistakes assistants keep making
          </h2>
          <p className={s.lead}>
            About a dozen rule families, picked for precision over volume. A rule that can&apos;t stay quiet on clean
            code doesn&apos;t ship. These are the ones you&apos;ll meet most.
          </p>
        </div>

        <ul role="list" className={styles.grid}>
          {RULES.map((r) => (
            <li key={r.family} className={styles.card}>
              <div className={styles.cardTop}>
                <span className={styles.family}>{r.family}</span>
                <span className={`${styles.sev} ${styles[r.sev]}`}>{r.sev}</span>
              </div>
              <h3 className={styles.title}>{r.title}</h3>
              <pre className={styles.code}>
                <code>{r.code}</code>
              </pre>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export default RuleFamilies;
