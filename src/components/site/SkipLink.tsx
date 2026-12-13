"use client";
/**
 * SkipLink: the first tab stop on every page (rendered once, in the root layout).
 *
 * A plain <a href="#main"> has two problems in the App Router. Pages visited earlier stay mounted
 * but hidden, so the document can hold several <main id="main">. And a native fragment jump adds a
 * history entry the router doesn't own: going Back into it later changes the URL but leaves the
 * wrong page on screen. So once hydrated, the link focuses the visible <main> itself and adds no
 * history entry. Before hydration it works as a normal fragment link.
 */
export function SkipLink() {
  const onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const main = Array.from(document.querySelectorAll<HTMLElement>("main#main")).find((m) => m.getClientRects().length > 0);
    if (!main) return;
    e.preventDefault();
    if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
    main.focus();
  };
  return (
    <a className="skip-link" href="#main" onClick={onClick}>
      Skip to content
    </a>
  );
}

export default SkipLink;
