import type { Severity } from "@/engine/types";
import { SEVERITY_LABEL } from "./lib";
import styles from "./severity.module.css";

/**
 * Severity is never colour alone: each level has its own shape (octagon, triangle, diamond,
 * circle) and is always paired with a text label.
 */
export function SeverityIcon({ severity, size = 12 }: { severity: Severity; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 12 12", "aria-hidden": true, focusable: false } as const;
  const cls = `${styles.icon} ${styles[severity]}`;
  switch (severity) {
    case "critical":
      return (
        <svg {...common} className={cls}>
          <path
            fillRule="evenodd"
            d="M3.5 0.5h5l3 3v5l-3 3h-5l-3-3v-5zM5.2 2.6h1.6v4.2H5.2zM5.2 7.9h1.6v1.5H5.2z"
            fill="currentColor"
          />
        </svg>
      );
    case "high":
      return (
        <svg {...common} className={cls}>
          <path d="M6 0.6l5.6 10.4H0.4z" fill="currentColor" />
        </svg>
      );
    case "medium":
      return (
        <svg {...common} className={cls}>
          <path d="M6 0.4l5.6 5.6L6 11.6 0.4 6z" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg {...common} className={cls}>
          <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      );
  }
}

export function SeverityTag({ severity, compact = false }: { severity: Severity; compact?: boolean }) {
  return (
    <span className={`${styles.tag} ${styles[severity]} ${compact ? styles.compact : ""}`}>
      <SeverityIcon severity={severity} />
      <span>{SEVERITY_LABEL[severity]}</span>
    </span>
  );
}
