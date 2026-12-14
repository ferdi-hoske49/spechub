"use client";

/** Asks the diff (ReviewDiff) to expand a file so an element in it can be scrolled to. */
export const REVEAL_EVENT = "spechub:reveal-in-diff";

export interface RevealDetail {
  anchorId: string;
  path: string;
}

const safe = (path: string) => encodeURIComponent(path);

/** Anchor of a file block in the diff. */
export const diffFileAnchorId = (path: string) => `diff-file-${safe(path)}`;

/** Anchor of a line in the diff (`side` new: line of the new version, old: removed line of the old version). */
export const diffLineAnchorId = (path: string, side: "new" | "old", line: number) => `diff-line-${side}-${line}-${safe(path)}`;

/** Scrolls to an element and highlights it briefly. */
export function scrollToAndFlash(el: HTMLElement) {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.add("diff-flash");
  window.setTimeout(() => el.classList.remove("diff-flash"), 1600);
}

/**
 * Scrolls to an element in the diff (review comment, discussion thread, line), expanding its file first if it is collapsed.
 * When the element is not in the diff (e.g. the line is no longer part of it), the file itself is shown.
 */
export function revealInDiff(anchorId: string, path: string | null) {
  const el = document.getElementById(anchorId);
  if (el) scrollToAndFlash(el);
  else if (path) window.dispatchEvent(new CustomEvent<RevealDetail>(REVEAL_EVENT, { detail: { anchorId, path } }));
}
