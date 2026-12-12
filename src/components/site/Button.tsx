/**
 * Button: the one button style of the site and app.
 *
 * Props
 * - variant: "primary" (chartreuse, one per view) | "secondary" (outlined) | "ghost" (text only). Default "primary".
 * - size: "md" (40px, nav) | "lg" (48px, hero and forms). Default "md". Both reach 44px tap height on touch screens.
 * - href: renders a link. Internal paths ("/scan", "/#id") use next/link; http(s) URLs open as a plain <a>.
 *   Without href it renders a <button> (type defaults to "button"; pass type="submit" in forms).
 * - block: full width. Phones get full width automatically through the `fullOnPhone` default (true).
 * - icon: optional trailing node (e.g. <ArrowIcon />), hidden from screen readers.
 * Any other <a>/<button> attributes pass through (aria-*, onClick, target...).
 *
 * Label it verb + object: "Scan a repo", "View an example report".
 */
import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import styles from "./Button.module.css";

type Common = {
  variant?: "primary" | "secondary" | "ghost";
  size?: "md" | "lg";
  block?: boolean;
  fullOnPhone?: boolean;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
};

type AsLink = Common & { href: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "className" | "children">;
type AsButton = Common & { href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children">;

export type ButtonProps = AsLink | AsButton;

export function Button(props: ButtonProps) {
  const {
    variant = "primary",
    size = "md",
    block = false,
    fullOnPhone = true,
    icon,
    className,
    children,
    ...rest
  } = props;

  const cls = [
    styles.button,
    styles[variant],
    styles[size],
    block ? styles.block : "",
    fullOnPhone ? styles.fullOnPhone : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const inner = (
    <>
      <span className={styles.label}>{children}</span>
      {icon ? (
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
      ) : null}
    </>
  );

  if ("href" in rest && typeof rest.href === "string") {
    const { href, ...anchor } = rest as AsLink;
    if (/^https?:\/\//.test(href)) {
      return (
        <a className={cls} href={href} {...anchor}>
          {inner}
        </a>
      );
    }
    return (
      <Link className={cls} href={href} {...anchor}>
        {inner}
      </Link>
    );
  }

  const { type = "button", ...button } = rest as AsButton;
  return (
    <button className={cls} type={type} {...button}>
      {inner}
    </button>
  );
}

/** Small right arrow used as a trailing button icon. Nudges right on hover. */
export function ArrowIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
      <path d="M2 7h9M7.5 3.5 11 7l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

export default Button;
