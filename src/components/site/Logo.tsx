/**
 * Logo: the Shipcheck mark and wordmark.
 *
 * Props
 * - href: when set (e.g. "/"), the logo is a link named "Shipcheck home". Omit for a static logo.
 * - markOnly: render only the square mark (still named "Shipcheck" for screen readers).
 * - className: extra class for placement.
 */
import Link from "next/link";
import styles from "./Logo.module.css";

export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg className={styles.mark} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="1.25" y="1.25" width="21.5" height="21.5" rx="5" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.5" />
      <path d="M6.5 12.4 10.2 16 17.5 7.5" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="square" />
    </svg>
  );
}

export function Logo({ href, markOnly = false, className }: { href?: string; markOnly?: boolean; className?: string }) {
  const content = (
    <>
      <LogoMark />
      {markOnly ? <span className="visually-hidden">Shipcheck</span> : <span className={styles.word}>Shipcheck</span>}
    </>
  );
  const cls = [styles.logo, className ?? ""].join(" ");
  if (href) {
    return (
      <Link href={href} className={cls} aria-label="Shipcheck home">
        {content}
      </Link>
    );
  }
  return <span className={cls}>{content}</span>;
}

export default Logo;
