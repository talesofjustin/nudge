"use client";

import { useEffect, useState } from "react";

// Edge fades for a scrolling list: shown only where there is more to scroll.
// The list itself must reserve padding at its ends (SCROLL_FADE_PAD, taller
// than the fade) so the last item can scroll fully clear of the fade.
export const SCROLL_FADE_PAD = "pt-1 pb-7";

export function useScrollEdges(node: HTMLElement | null) {
  const [edges, setEdges] = useState({ top: false, bottom: false });
  // ResizeObserver rather than a one-shot effect: popover content mounts into
  // its portal slightly after it opens, and lists grow (a new category).
  useEffect(() => {
    if (!node) return;
    const update = () =>
      setEdges({
        top: node.scrollTop > 1,
        bottom: node.scrollTop + node.clientHeight < node.scrollHeight - 1,
      });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(node);
    for (const child of Array.from(node.children)) ro.observe(child);
    node.addEventListener("scroll", update, { passive: true });
    return () => {
      ro.disconnect();
      node.removeEventListener("scroll", update);
    };
  }, [node]);
  return edges;
}

export function ScrollFades({ top, bottom }: { top: boolean; bottom: boolean }) {
  return (
    <>
      {top && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-5 rounded-t-xl bg-gradient-to-b from-surface to-transparent" />
      )}
      {bottom && (
        <div
          data-testid="scroll-fade-bottom"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-6 rounded-b-xl bg-gradient-to-t from-surface to-transparent"
        />
      )}
    </>
  );
}
