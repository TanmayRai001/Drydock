/** Closing section: big type and the repo-URL form. Submits natively as GET /scan?repo=<url>. */
import Form from "next/form";
import Link from "next/link";
import { ArrowIcon, Button } from "./Button";
import styles from "./CloseCta.module.css";

export function CloseCta() {
  return (
    <section id="scan" className={styles.close} aria-labelledby="close-title">
      <div className={`wrap ${styles.inner}`}>
        <h2 id="close-title" className={styles.title}>
          See what&apos;s in your repo before anyone else does.
        </h2>
        <Form action="/scan" className={styles.form}>
          <label htmlFor="repo-url" className={styles.label}>
            Public GitHub repository URL
          </label>
          <div className={styles.row}>
            <input
              id="repo-url"
              name="repo"
              type="text"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              autoCapitalize="none"
              required
              placeholder="https://github.com/you/your-app"
              className={styles.input}
              aria-describedby="repo-hint"
            />
            <Button type="submit" variant="primary" size="lg" icon={<ArrowIcon />}>
              Scan repo
            </Button>
          </div>
          <p id="repo-hint" className={styles.hint}>
            Public repos only. For private code, use{" "}
            <Link href="/#local" className={styles.hintLink}>
              local mode
            </Link>
            .
          </p>
        </Form>
      </div>
    </section>
  );
}

export default CloseCta;
