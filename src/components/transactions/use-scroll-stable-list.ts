"use client";

import { useCallback, useEffect, useRef } from "react";

// Keeps the viewport still when rows leave the transactions list.
//
// Removing a row (a categorised row dropping out of the "need review"
// filter, a deleted row) makes the page shorter. Near the end of the list
// that is a problem: the browser has to clamp the scroll position to the new,
// smaller maximum, so the content visibly jumps by the removed height on every
// action. Scroll anchoring can't help — there is nothing left to scroll to.
//
// The fix is to reserve the list's height at the start of an interaction:
// the list container gets min-height = its current height, so a removed row
// leaves empty space at the end instead of shortening the page, and the rows
// below slide up under the cursor with the scroll position untouched. The
// reservation is released as soon as it can't be on screen (the end of the
// list scrolls well out of view) or the view itself changes (filters, chips,
// refetch), so it never lingers as dead space.
//
// Done once here, in the shared table, rather than in each action: any pointer
// or keyboard interaction inside the transactions view locks the height first,
// before whatever it triggers can change the list.
export function useScrollStableList(resetKey: unknown) {
  const listRef = useRef<HTMLDivElement>(null);

  const lock = useCallback(() => {
    const el = listRef.current;
    if (el) el.style.minHeight = `${el.offsetHeight}px`;
  }, []);

  const release = useCallback(() => {
    const el = listRef.current;
    if (el) el.style.minHeight = "";
  }, []);

  // A different view (filters, chips, refetched rows) starts from scratch.
  useEffect(() => {
    release();
  }, [resetKey, release]);

  // Once the last row is comfortably below the viewport the reserved space
  // can't be visible, so dropping it can't move anything.
  useEffect(() => {
    function onScroll() {
      const el = listRef.current;
      if (!el || !el.style.minHeight) return;
      const rows = el.querySelectorAll("tbody > tr");
      const last = rows[rows.length - 1];
      if (last && last.getBoundingClientRect().bottom > window.innerHeight + 80) release();
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [release]);

  return { listRef, lock };
}
