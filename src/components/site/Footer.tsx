/**
 * Footer: shared by the landing page and the /scan app. No props.
 * Links use absolute paths ("/#id") so they work from any route.
 */
import Link from "next/link";
import { Logo } from "./Logo";
import { GITHUB_URL } from "./links";
import styles from "./Footer.module.css";

const COLUMNS = [
  {
    title: "Product",
    links: [
      { label: "Scan a repo", href: "/scan" },
      { label: "Example report", href: "/scan?example=demo" },
      { label: "NodeGoat report", href: "/scan?example=nodegoat" },
      { label: "What it catches", href: "/#product" },
      { label: "Local mode", href: "/#local" },
    ],
  },
  {
    title: "Project",
    links: [
      { label: "How it works", href: "/#how-it-works" },
      { label: "Benchmark", href: "/benchmark" },
      { label: "Limitations", href: "/limitations" },
      { label: "Roadmap", href: "/#roadmap" },
      ...(GITHUB_URL ? [{ label: "Source on GitHub", href: GITHUB_URL, external: true as const }] : []),
    ],
  },
];

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`wrap ${styles.grid}`}>
        <div className={styles.brand}>
          <Logo href="/" />
          <p className={styles.note}>
            A security pre-flight check for JavaScript and TypeScript. Deterministic rules decide what is a bug.
            Open source and free.
          </p>
        </div>
        {COLUMNS.map((col) => (
          <nav key={col.title} className={styles.col} aria-label={col.title}>
            <h2 className={styles.colTitle}>{col.title}</h2>
            <ul role="list">
              {col.links.map((l) => (
                <li key={l.label}>
                  {"external" in l ? (
                    <a className={`${styles.link} link-draw`} href={l.href} target="_blank" rel="noreferrer">
                      {l.label}
                    </a>
                  ) : (
                    <Link className={`${styles.link} link-draw`} href={l.href}>
                      {l.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="wrap">
        <div className={styles.base}>
          <p>Shipcheck reads code. It never installs, builds or runs it.</p>
          <p className="mono">JS · TS · v1</p>
        </div>
      </div>
    </footer>
  );
}

export default Footer;
