"use client";

import { useState } from "react";
import { FilterIcon } from "@/components/icons/dashboard-icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { chipVisible } from "@/lib/review-filter";
import type { BookInfo } from "@/components/transactions/book-picker";

// Bulk "Set book" in the selection bar. Only rendered with more than one book.
function BulkSetBook({ books, onSet }: { books: BookInfo[]; onSet: (bookId: string | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="font-medium text-violet-600 hover:underline">
          Set book
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-44 p-1" align="end">
        {books.map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => {
              onSet(b.id);
              setOpen(false);
            }}
            className="block w-full rounded-lg px-2 py-1.5 text-left text-[13px] text-foreground hover:bg-canvas"
          >
            {b.name}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            onSet(null);
            setOpen(false);
          }}
          className="block w-full rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-canvas"
        >
          No book
        </button>
      </PopoverContent>
    </Popover>
  );
}

function formatDay(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function formatDayWithYear(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatRangeLabel(dateFrom: string, dateTo: string): string {
  return `${formatDay(dateFrom)} – ${formatDayWithYear(dateTo)}`;
}

// Same active treatment as the toolbar's SecondaryFilterChip (violet
// border + tint once engaged) plus a filter icon so the chip reads as
// "click to filter" rather than a static status badge, and a visible
// hover state so it doesn't look inert before the first click.
function StatusChip({
  active,
  tone,
  onClick,
  children,
}: {
  active: boolean;
  tone: "amber" | "violet";
  onClick: () => void;
  children: React.ReactNode;
}) {
  const colorVar = tone === "amber" ? "var(--amber)" : "var(--violet-400)";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-all hover:brightness-95 active:scale-[0.97] ${
        active ? `ring-2 ring-offset-1 ring-offset-canvas ${tone === "amber" ? "ring-amber" : "ring-violet-400"}` : ""
      }`}
      style={{
        backgroundColor: `color-mix(in srgb, ${colorVar} 22%, var(--tint-base))`,
        color: `color-mix(in srgb, ${colorVar} 70%, black)`,
      }}
    >
      <FilterIcon className="h-3 w-3 shrink-0 opacity-70" />
      {children}
      {active && <span aria-hidden>×</span>}
    </button>
  );
}

export function ContextStrip({
  dateFrom,
  dateTo,
  count,
  needsReviewCount,
  needsReviewLabel,
  showOnlyNeedsReview,
  onToggleNeedsReview,
  unreviewedCount,
  showOnlyUnreviewed,
  onToggleUnreviewed,
  duplicateCount,
  duplicateBannerDismissed,
  onReviewDuplicates,
  onDismissDuplicateBanner,
  selectedCount,
  confirmingDelete,
  deleting,
  marking,
  onStartConfirmDelete,
  onCancelDelete,
  onConfirmDelete,
  onMarkReviewed,
  books = [],
  onBulkSetBook,
  needsBookCount = 0,
  showOnlyNeedsBook = false,
  onToggleNeedsBook,
  selectedSuggestionCount = 0,
  onConfirmSuggestions,
  viewSuggestionCount = 0,
}: {
  dateFrom: string;
  dateTo: string;
  count: number;
  needsReviewCount: number;
  needsReviewLabel: string;
  showOnlyNeedsReview: boolean;
  onToggleNeedsReview: () => void;
  unreviewedCount: number;
  showOnlyUnreviewed: boolean;
  onToggleUnreviewed: () => void;
  duplicateCount: number;
  duplicateBannerDismissed: boolean;
  onReviewDuplicates: () => void;
  onDismissDuplicateBanner: () => void;
  selectedCount: number;
  confirmingDelete: boolean;
  deleting: boolean;
  marking: boolean;
  onStartConfirmDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onMarkReviewed: () => void;
  // Book features (more than one book): empty `books` hides them.
  books?: BookInfo[];
  onBulkSetBook?: (bookId: string | null) => void;
  needsBookCount?: number;
  showOnlyNeedsBook?: boolean;
  onToggleNeedsBook?: () => void;
  // Suggestions (dashed auto badges) among the selected rows / in the view.
  selectedSuggestionCount?: number;
  onConfirmSuggestions?: (scope: "selection" | "view") => void;
  viewSuggestionCount?: number;
}) {
  const [confirmingAll, setConfirmingAll] = useState(false);
  // A fragment, not a wrapper div: the selection bar below is `sticky`, and a
  // sticky element only sticks within its parent — a wrapper just 44px tall
  // would pin it nowhere, leaving "Mark as reviewed" scrolled out of reach.
  return (
    <>
      {duplicateCount > 0 && !duplicateBannerDismissed && (
        <div className="flex items-center justify-between gap-3 border-b border-border bg-canvas px-4 py-2">
          <span className="text-[12.5px] text-foreground">
            <span className="font-medium">{duplicateCount}</span> possible duplicate
            {duplicateCount === 1 ? "" : "s"} found ·{" "}
            <button type="button" onClick={onReviewDuplicates} className="font-medium text-violet-600 hover:underline">
              Review
            </button>
          </span>
          <button
            type="button"
            onClick={onDismissDuplicateBanner}
            className="text-[12px] text-muted hover:text-foreground"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sticky only while a selection is active — that's the moment Delete
          / Mark as reviewed need to stay reachable without scrolling back
          up. The table header's own sticky offset (transactions-view.tsx)
          shifts down to match this row's height (h-11) so the two don't
          overlap once both are pinned to the viewport top. */}
      <div
        className={`flex h-11 items-center justify-between gap-3 border-b border-border bg-canvas px-4 ${
          selectedCount > 0 ? "sticky top-0 z-20" : ""
        }`}
      >
        <span className="text-[12.5px] text-muted">
          {formatRangeLabel(dateFrom, dateTo)} · {count} transaction{count === 1 ? "" : "s"}
        </span>

        {selectedCount > 0 ? (
          confirmingDelete ? (
            <div className="flex items-center gap-2 text-[12.5px]">
              <span className="text-muted">Delete {selectedCount} permanently?</span>
              <button
                type="button"
                onClick={onCancelDelete}
                disabled={deleting}
                className="font-medium text-muted hover:text-foreground disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmDelete}
                disabled={deleting}
                className="font-medium text-danger hover:underline disabled:opacity-50"
              >
                {deleting ? "Deleting…" : "Confirm"}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-[12.5px]">
              <span className="font-medium text-foreground">{selectedCount} selected</span>
              <span className="text-muted">·</span>
              <button
                type="button"
                onClick={onMarkReviewed}
                disabled={marking}
                className="font-medium text-violet-600 hover:underline disabled:opacity-50"
              >
                {marking ? "Marking…" : "Mark as reviewed"}
              </button>
              {selectedSuggestionCount > 0 && onConfirmSuggestions && (
                <>
                  <span className="text-muted">·</span>
                  <button
                    type="button"
                    onClick={() => onConfirmSuggestions("selection")}
                    className="font-medium text-violet-600 hover:underline"
                  >
                    Confirm suggestions ({selectedSuggestionCount})
                  </button>
                </>
              )}
              {books.length > 1 && onBulkSetBook && (
                <>
                  <span className="text-muted">·</span>
                  <BulkSetBook books={books} onSet={onBulkSetBook} />
                </>
              )}
              <span className="text-muted">·</span>
              <button
                type="button"
                onClick={onStartConfirmDelete}
                className="font-medium text-danger hover:underline"
              >
                Delete
              </button>
            </div>
          )
        ) : (
          <div className="flex items-center gap-2">
            {/* An active filter keeps its chip even at zero, so it can always be turned off. */}
            {chipVisible(needsReviewCount, showOnlyNeedsReview) && (
              <StatusChip tone="amber" active={showOnlyNeedsReview} onClick={onToggleNeedsReview}>
                {needsReviewCount} {needsReviewLabel}
              </StatusChip>
            )}
            {books.length > 1 && onToggleNeedsBook && chipVisible(needsBookCount, showOnlyNeedsBook) && (
              <StatusChip tone="amber" active={showOnlyNeedsBook} onClick={onToggleNeedsBook}>
                {needsBookCount} need a book
              </StatusChip>
            )}
            {chipVisible(unreviewedCount, showOnlyUnreviewed) && (
              <StatusChip tone="violet" active={showOnlyUnreviewed} onClick={onToggleUnreviewed}>
                {unreviewedCount} auto-categorised, not yet reviewed
              </StatusChip>
            )}
            {showOnlyUnreviewed && viewSuggestionCount > 0 && onConfirmSuggestions && (
              confirmingAll ? (
                <span className="flex items-center gap-2 text-[12.5px]">
                  <span className="text-muted">
                    Confirm {viewSuggestionCount} suggestion{viewSuggestionCount === 1 ? "" : "s"}?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmingAll(false)}
                    className="font-medium text-muted hover:text-foreground"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingAll(false);
                      onConfirmSuggestions("view");
                    }}
                    className="font-medium text-violet-600 hover:underline"
                  >
                    Confirm
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingAll(true)}
                  className="text-[12.5px] font-medium text-violet-600 hover:underline"
                >
                  Confirm all suggestions in this view
                </button>
              )
            )}
          </div>
        )}
      </div>
    </>
  );
}
