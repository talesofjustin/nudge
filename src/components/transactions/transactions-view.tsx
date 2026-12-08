"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { CheckIcon } from "@/components/icons/dashboard-icons";
import { TransactionsToolbar } from "@/components/transactions/transactions-toolbar";
import { isSuggestion } from "@/lib/suggestion";
import { unionIds } from "@/lib/union-ids";
import { ApplyRulesAction } from "@/components/transactions/apply-rules-action";
import { ContextStrip } from "@/components/transactions/context-strip";
import { TransactionRow } from "@/components/transactions/transaction-row";
import { DuplicateReview } from "@/components/transactions/duplicate-review";
import { useScrollStableList } from "@/components/transactions/use-scroll-stable-list";
import type { CategoryInfo } from "@/components/transactions/category-badge";
import type { BookInfo } from "@/components/transactions/book-picker";
import {
  getFilteredTransactions,
  updateTransaction,
  createCategory,
  updateCategory,
  deleteTransactions,
  markTransactionsReviewed,
  confirmSuggestions,
  unconfirmSuggestions,
  setRecipientBookRule,
  setRecipientCategoryRule,
  applyBookToUnassignedForRecipient,
  setTransactionsBook,
  resolveTransferFlag,
  unflagKnownRecipient,
  getDuplicateGroups,
  confirmDuplicateReview,
  type DuplicateDecision,
  type TransactionRowData,
  type DuplicateGroup,
} from "@/app/(app)/transactions/actions";
import {
  applyRuleForRecipient,
  restoreCategoryChanges,
  type AppliedChange,
} from "@/app/(app)/transactions/rule-actions";
import { saveTransactionSplits, type TransactionSplitData } from "@/app/(app)/transactions/split-actions";
import { filtersToSearchParams, type FiltersState } from "@/lib/transaction-filters";
import { identityKey } from "@/lib/counterparty-identity";
import type { CategoryKind } from "@/lib/supabase/database.types";

type ColumnAlign = "left" | "right" | "center";

const NO_IDS: Set<string> = new Set();

function getColumns(showBookColumn: boolean): { label: string; width: string; align?: ColumnAlign }[] {
  const base: { label: string; width: string; align?: ColumnAlign }[] = [
    { label: "", width: "3%", align: "center" },
    { label: "Date", width: "7%" },
    { label: "Recipient", width: showBookColumn ? "20%" : "24%" },
    { label: "Note", width: showBookColumn ? "15%" : "17%" },
    { label: "Amount", width: "10%", align: "right" },
    { label: "Category", width: "12%" },
  ];
  if (showBookColumn) base.push({ label: "Book", width: "11%" });
  base.push({ label: "Account", width: "10%" }, { label: "Recurring", width: "7%", align: "center" });
  return base;
}

export type ImportReviewContext = {
  accountName: string;
  bookName: string | null;
  statementStartDate: string | null;
  statementEndDate: string | null;
};

function formatReviewPeriod(start: string | null, end: string | null): string {
  if (!start || !end) return "";
  const fmt = (d: string) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
  return `${fmt(start)} – ${fmt(end)}`;
}

export function TransactionsView({
  accounts,
  books,
  categories: initialCategories,
  initialRows,
  initialFilters,
  paydayAnchorDay,
  importContext = null,
}: {
  accounts: { id: string; name: string }[];
  books: BookInfo[];
  categories: CategoryInfo[];
  initialRows: TransactionRowData[];
  initialFilters: FiltersState;
  paydayAnchorDay: number | null;
  importContext?: ImportReviewContext | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [filters, setFilters] = useState<FiltersState>(initialFilters);
  const [categories, setCategories] = useState<CategoryInfo[]>(initialCategories);
  const [rows, setRows] = useState<TransactionRowData[]>(initialRows);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [marking, setMarking] = useState(false);
  // Bookmarkable like the other toolbar filters (see the URL-sync effect
  // below), but deliberately kept out of `filters`/buildFilterParams — it's
  // a pure client-side view over already-fetched `rows`, not a server
  // query param, so toggling it must never trigger the debounced refetch.
  const [showOnlyNeedsReview, setShowOnlyNeedsReview] = useState(() => searchParams.get("review") === "1");
  const [showOnlyUnreviewed, setShowOnlyUnreviewed] = useState(false);
  const [showOnlyNeedsBook, setShowOnlyNeedsBook] = useState(false);
  // Rows acted on while the needs-review filter is active. They stay in
  // `visibleRows`, in place and with their controls, until the view changes
  // (a filter, chip or reload) — so a recurring flag or a mistake can still
  // be fixed after the row stopped needing review. Tagged with the view they
  // belong to rather than cleared by an effect: a stale tag is simply
  // ignored. What the toast's "Undo" reverts is tracked separately below.
  const viewKey = `${showOnlyNeedsReview}|${showOnlyUnreviewed}|${showOnlyNeedsBook}|${JSON.stringify(filters)}`;
  // Filters a row can stop matching by being acted on (and that therefore
  // keep acted-on rows in place, see touchedIds).
  const resolvingFilterActive = showOnlyNeedsReview || showOnlyNeedsBook || showOnlyUnreviewed;
  const [touched, setTouched] = useState<{ key: string; ids: Set<string> }>({ key: viewKey, ids: new Set() });
  const touchedIds = touched.key === viewKey ? touched.ids : NO_IDS;
  const [reviewToast, setReviewToast] = useState<{ ids: string[]; message: string; undo: () => void } | null>(null);
  const toastHideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [duplicateGroups, setDuplicateGroups] = useState<DuplicateGroup[] | null>(null);
  const [duplicateBannerDismissed, setDuplicateBannerDismissed] = useState(false);
  const [reviewingDuplicates, setReviewingDuplicates] = useState(false);
  const [savingDuplicates, setSavingDuplicates] = useState(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [duplicateToast, setDuplicateToast] = useState<string | null>(null);
  const isFirstRender = useRef(true);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const showBookFeature = books.length > 1;

  const accountsById = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts]);

  useEffect(() => {
    (async () => {
      setDuplicateGroups(await getDuplicateGroups());
    })();
  }, []);

  // A split transaction's own categoryId stops being the source of truth
  // once it has splits (see transactions/split-actions.ts) — counting and
  // filtering both need to look at the split lines instead, and the count
  // reflects individual lines still needing a category, not "1 per
  // transaction", so it's an honest picture of what's left to resolve.
  function isFullyCategorized(r: TransactionRowData): boolean {
    return r.splits.length > 0 ? r.splits.every((s) => s.categoryId !== null) : r.categoryId !== null;
  }
  const unreviewedCount = rows.filter((r) => r.categorySource === "auto" && !r.reviewedAt).length;

  function isRowResolved(r: TransactionRowData): boolean {
    return r.isTransfer || isFullyCategorized(r);
  }

  // The "needs review" indicator's scope: uncategorized (transfers never
  // count — they can't be categorised) OR, once there's more than one
  // book, missing a book assignment. Distinct from isRowResolved above,
  // which stays category-only since that one drives import-review
  // progress specifically, not this general-purpose indicator.
  function needsReview(r: TransactionRowData): boolean {
    const categoryNeeded = !r.isTransfer && !isFullyCategorized(r);
    return categoryNeeded || needsBook(r);
  }
  // Transfers between own accounts never need a book.
  function needsBook(r: TransactionRowData): boolean {
    return showBookFeature && !r.isTransfer && !r.bookId;
  }
  const needsBookCount = rows.filter(needsBook).length;
  const needsReviewCount = rows.filter(needsReview).length;
  const needsReviewLabel = showBookFeature ? "need review" : "uncategorized";

  // Reviewing a single import (arrived via the review-queue link, see
  // import/review-queue-actions.ts): `rows` is already scoped to exactly
  // that import's transactions by the importId filter, so its own
  // progress can be read straight off local state — no separate fetch.
  const isReviewingImport = !!filters.importId && !!importContext;
  const importTotal = rows.length;
  const importCategorized = rows.filter(isRowResolved).length;
  const [justCompleted, setJustCompleted] = useState(false);
  const wasAllDoneRef = useRef(false);
  useEffect(() => {
    if (!isReviewingImport) return;
    const allDone = importTotal > 0 && importCategorized === importTotal;
    if (allDone && !wasAllDoneRef.current) setJustCompleted(true);
    wasAllDoneRef.current = allDone;
  }, [isReviewingImport, importTotal, importCategorized]);

  const visibleRows = rows
    .filter((r) => {
      // A row acted on in this view stays visible (see touchedIds) instead
      // of disappearing the moment it would otherwise fail this filter.
      if (showOnlyNeedsReview && !needsReview(r) && !touchedIds.has(r.id)) return false;
      if (showOnlyUnreviewed && !isSuggestion(r) && !touchedIds.has(r.id)) return false;
      if (showOnlyNeedsBook && !needsBook(r) && !touchedIds.has(r.id)) return false;
      return true;
    })
    // Import review lists unresolved rows first; a row acted on in this view
    // keeps its place instead of dropping to the resolved ones at the end.
    .sort((a, b) => {
      if (!isReviewingImport) return 0;
      const settled = (r: TransactionRowData) => Number(isRowResolved(r) && !touchedIds.has(r.id));
      return settled(a) - settled(b);
    });

  // Rows leaving the list must not move the viewport (see the hook). The
  // reservation starts over whenever the view itself changes.
  const { listRef, lock: lockListHeight } = useScrollStableList(viewKey);

  // The `indeterminate` visual state has no JSX prop — it's DOM-property
  // only, so it has to be imperatively synced onto the checkbox element.
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selectedIds.size > 0 && selectedIds.size < visibleRows.length;
    }
  }, [selectedIds, visibleRows.length]);

  function buildFilterParams() {
    const min = filters.amountMin.trim() ? Number(filters.amountMin) : null;
    const max = filters.amountMax.trim() ? Number(filters.amountMax) : null;
    return {
      bookId: filters.bookId,
      accountId: filters.accountId,
      categoryIds: filters.categoryIds,
      amountMin: min !== null && !Number.isNaN(min) ? min : null,
      amountMax: max !== null && !Number.isNaN(max) ? max : null,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      recipient: filters.recipient,
      importId: filters.importId,
    };
  }

  function buildUrlParams() {
    const params = filtersToSearchParams(filters);
    if (showOnlyNeedsReview) params.set("review", "1");
    return params;
  }

  // Debounced refetch + URL sync whenever any filter changes (skips the
  // first render — the server already fetched matching the initial URL).
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }

    router.replace(`${pathname}?${buildUrlParams().toString()}`, { scroll: false });

    const timeout = setTimeout(async () => {
      setLoading(true);
      setError(null);
      setSelectedIds(new Set());

      const res = await getFilteredTransactions(buildFilterParams());

      setLoading(false);
      if (!res.success) {
        setError(res.error);
        return;
      }
      setRows(res.rows);
    }, 400);

    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);

  // The needs-review toggle is view-only (see its useState comment above)
  // — URL-synced on its own so refreshing/sharing the link preserves it,
  // but without the debounced network refetch the filters effect above
  // triggers.
  const isFirstReviewRender = useRef(true);
  useEffect(() => {
    if (isFirstReviewRender.current) {
      isFirstReviewRender.current = false;
      return;
    }
    router.replace(`${pathname}?${buildUrlParams().toString()}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showOnlyNeedsReview]);

  // Keeps a just-resolved row in the filtered list (marked as updated) and
  // surfaces a toast whose "Undo" reverses exactly that change. Only fires
  // while the needs-review filter is actually active — outside it nothing
  // would leave the list.
  // Puts rows in the "stays visible" set. Called BEFORE the optimistic
  // update that could make them fail the filter, in the same render batch:
  // marking them only after the server round-trip let the row drop out of
  // the list for that moment and then come back.
  function keepVisible(ids: string[]) {
    if (!resolvingFilterActive || ids.length === 0) return;
    setTouched((prev) => {
      const next = new Set(prev.key === viewKey ? prev.ids : []);
      ids.forEach((id) => next.add(id));
      return { key: viewKey, ids: next };
    });
  }

  function flashResolved(ids: string[], message: string, undo: () => void) {
    if (!resolvingFilterActive || ids.length === 0) return;

    keepVisible(ids);
    showToast(ids, message, undo);
  }

  // A toast with Undo, shown whether or not a filter is active.
  function showToast(ids: string[], message: string, undo: () => void) {
    if (toastHideTimeoutRef.current) clearTimeout(toastHideTimeoutRef.current);
    setReviewToast({ ids, message, undo });
    toastHideTimeoutRef.current = setTimeout(() => {
      setReviewToast((t) => (t && t.ids === ids ? null : t));
    }, 5000);
  }

  function handleUndoToast() {
    if (!reviewToast) return;
    // The row stays where it is: it needs review again after the undo, and
    // stays in the acted-on set so it can't flicker out in between.
    reviewToast.undo();
    if (toastHideTimeoutRef.current) clearTimeout(toastHideTimeoutRef.current);
    setReviewToast(null);
  }

  function handleFilterChange(patch: Partial<FiltersState>) {
    setFilters((prev) => ({ ...prev, ...patch }));
  }

  function handleFilterByRecipient(recipient: string) {
    handleFilterChange({ recipient });
  }

  async function handleUpdate(
    id: string,
    updates: {
      description?: string;
      categoryId?: string | null;
      categorySource?: "manual" | "auto" | null;
      reviewedAt?: string | null;
      isRecurring?: boolean;
      bookId?: string | null;
    },
  ) {
    const prevRow = rows.find((r) => r.id === id);
    // Same batch as the optimistic update: the row never leaves the filtered
    // list, not even for the duration of the server call (category, same
    // category again, recurring, undo).
    if (prevRow && (needsReview(prevRow) || needsBook(prevRow) || isSuggestion(prevRow))) keepVisible([id]);
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...toRowPatch(updates) } : r)));
    await updateTransaction(id, updates);

    // Flagging/unflagging recurring status can create, extend, or reassign
    // a whole recurring_groups cluster server-side — a refetch is the only
    // way this row (and any siblings in the same amount cluster) picks up
    // the server-computed recurring fields. Only those fields are merged
    // into the rows already on screen: replacing the list would reorder
    // rows (and discard edits still in flight) just to learn three values.
    if (updates.isRecurring !== undefined) {
      const res = await getFilteredTransactions(buildFilterParams());
      if (res.success) {
        const fresh = new Map(res.rows.map((r) => [r.id, r]));
        setRows((prev) =>
          prev.map((r) => {
            const f = fresh.get(r.id);
            return f
              ? {
                  ...r,
                  isRecurring: f.isRecurring,
                  recurringTypicalAmount: f.recurringTypicalAmount,
                  isRecurringOutlier: f.isRecurringOutlier,
                }
              : r;
          }),
        );
      }
    }

    if (prevRow) {
      const nextRow = { ...prevRow, ...toRowPatch(updates) };
      if (needsReview(prevRow) && !needsReview(nextRow)) {
        if (updates.categoryId !== undefined) {
          const categoryName = categories.find((c) => c.id === updates.categoryId)?.name;
          flashResolved([id], categoryName ? `Categorized as ${categoryName}` : "Categorized", () =>
            handleUpdate(id, {
              categoryId: prevRow.categoryId,
              categorySource: prevRow.categorySource,
              reviewedAt: prevRow.reviewedAt,
            }),
          );
        } else if (updates.bookId !== undefined) {
          const bookName = books.find((b) => b.id === updates.bookId)?.name;
          flashResolved([id], bookName ? `Assigned to ${bookName}` : "Book assigned", () =>
            handleUpdate(id, { bookId: prevRow.bookId }),
          );
        }
      }
    }
  }

  // Confirms suggestions (one row, the selection or everything in the view).
  // Same batch as the optimistic update: rows are kept visible first, so
  // nothing leaves the list or moves. Never touches rules. One Undo for all.
  async function confirmSuggestionRows(targets: TransactionRowData[], message: string) {
    if (targets.length === 0) return;
    const ids = targets.map((r) => r.id);
    const idSet = new Set(ids);
    const now = new Date().toISOString();
    keepVisible(ids);
    setRows((prev) =>
      prev.map((r) => (idSet.has(r.id) ? { ...r, categorySource: "manual" as const, reviewedAt: now } : r)),
    );
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set([...prev].filter((id) => !idSet.has(id)))));
    showToast(ids, message, () => {
      setRows((prev) =>
        prev.map((r) => (idSet.has(r.id) ? { ...r, categorySource: "auto" as const, reviewedAt: null } : r)),
      );
      void unconfirmSuggestions(ids);
    });
    await confirmSuggestions(ids);
  }

  function handleConfirmSuggestion(id: string) {
    const row = rows.find((r) => r.id === id);
    if (row && isSuggestion(row)) void confirmSuggestionRows([row], "Suggestion confirmed");
  }

  function handleConfirmSuggestions(scope: "selection" | "view") {
    const pool = scope === "selection" ? rows.filter((r) => selectedIds.has(r.id)) : visibleRows;
    const targets = pool.filter(isSuggestion);
    void confirmSuggestionRows(
      targets,
      targets.length === 1 ? "Suggestion confirmed" : `${targets.length} suggestions confirmed`,
    );
  }

  async function handleDeleteRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
    setSelectedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    await deleteTransactions([id]);
  }

  async function handleCreateCategory(
    name: string,
    color: string,
    icon: string,
    kind: CategoryKind,
    bookIds: string[] = [],
  ): Promise<CategoryInfo | null> {
    const created = await createCategory(name, color, icon, kind, bookIds);
    if (created) {
      setCategories((prev) => [...prev, created]);
    }
    return created;
  }

  async function handleUpdateCategory(
    id: string,
    updates: { name: string; color: string; icon: string; kind: CategoryKind },
  ) {
    setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));
    await updateCategory(id, updates);
  }

  // "Remember for [recipient]" on a book: saves the rule and fills in the
  // book on that recipient's other transactions that have none yet (never
  // a book set by hand, never a transfer). Undo reverts both.
  async function handleOfferBookRule(recipient: string, bookId: string, sourceId: string) {
    const source = rows.find((r) => r.id === sourceId);
    const iban = source?.counterpartyIban ?? null;
    const prevSourceBook = source?.bookId ?? null;
    await setRecipientBookRule(recipient, bookId, iban);
    const res = await applyBookToUnassignedForRecipient(recipient, iban, bookId, sourceId);
    if (!res.success || res.ids.length === 0) return;
    const applied = new Set(res.ids);
    keepVisible(res.ids);
    setRows((prev) => prev.map((r) => (applied.has(r.id) ? { ...r, bookId } : r)));
    const bookName = books.find((b) => b.id === bookId)?.name ?? "this book";
    showToast(
      [sourceId, ...res.ids],
      `${bookName}: also applied to ${res.ids.length} other transaction${res.ids.length === 1 ? "" : "s"}`,
      () => {
        setRows((prev) =>
          prev.map((r) => (applied.has(r.id) ? { ...r, bookId: null } : r.id === sourceId ? { ...r, bookId: prevSourceBook } : r)),
        );
        void setTransactionsBook(res.ids, null);
        void setTransactionsBook([sourceId], prevSourceBook);
      },
    );
  }

  // "Remember for [recipient]" on a category: saves the rule and applies it to
  // the recipient's other transactions that are uncategorised or still an
  // unconfirmed automatic category (never a manual or confirmed one, never a
  // transfer). They get the dashed "suggested" badge; Undo puts every one
  // back exactly as it was.
  async function handleOfferCategoryRule(recipient: string, categoryId: string, sourceId: string) {
    const row = rows.find((r) => r.id === sourceId);
    const iban = row?.counterpartyIban ?? null;
    // Category and book work run side by side (they touch different columns),
    // so both land in one render with one toast instead of one after the other.
    const bookId = row?.bookId && showBookFeature && !row.isTransfer ? row.bookId : null;
    const [, res, bookRes] = await Promise.all([
      setRecipientCategoryRule(recipient, categoryId, iban),
      applyRuleForRecipient(recipient, iban, categoryId, sourceId),
      bookId
        ? Promise.all([
            setRecipientBookRule(recipient, bookId, iban),
            applyBookToUnassignedForRecipient(recipient, iban, bookId, sourceId),
          ]).then(([, applied]) => applied)
        : Promise.resolve(null),
    ]);
    // The recipient's other rows that have no book yet get it with the
    // category (never one set by hand, never a transfer). One toast, one Undo.
    const book =
      bookId && bookRes && bookRes.success && bookRes.ids.length > 0 ? { bookId, ids: bookRes.ids } : undefined;
    if (res.changes.length === 0 && !book) return;
    applyCategoryChanges(res.changes, book);
  }

  function applyCategoryChanges(changes: AppliedChange[], book?: { bookId: string; ids: string[] }) {
    const byId = new Map(changes.map((c) => [c.id, c]));
    const bookIds = new Set(book?.ids ?? []);
    const ids = unionIds(changes.map((c) => c.id), Array.from(bookIds));
    keepVisible(ids);
    setRows((prev) =>
      prev.map((r) => {
        const c = byId.get(r.id);
        const withCategory = c ? { ...r, categoryId: c.categoryId, categorySource: "auto" as const, reviewedAt: null } : r;
        return book && bookIds.has(r.id) ? { ...withCategory, bookId: book.bookId } : withCategory;
      }),
    );
    showToast(ids, `Applied to ${ids.length} transaction${ids.length === 1 ? "" : "s"}`, () => {
      setRows((prev) =>
        prev.map((r) => {
          const c = byId.get(r.id);
          const restored = c
            ? { ...r, categoryId: c.previous.categoryId, categorySource: c.previous.categorySource, reviewedAt: c.previous.reviewedAt }
            : r;
          return bookIds.has(r.id) ? { ...restored, bookId: null } : restored;
        }),
      );
      if (changes.length > 0) void restoreCategoryChanges(changes);
      if (book) void setTransactionsBook(book.ids, null);
    });
  }

  function handleSplitsChanged(id: string, splits: TransactionSplitData[]) {
    const prevRow = rows.find((r) => r.id === id);
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, splits } : r)));

    if (prevRow) {
      const nextRow = { ...prevRow, splits };
      if (needsReview(prevRow) && !needsReview(nextRow)) {
        const prevSplits = prevRow.splits;
        flashResolved([id], "Categorized", async () => {
          const res = await saveTransactionSplits(
            id,
            prevSplits.map((s) => ({ categoryId: s.categoryId, bookId: s.bookId, amount: s.amount, note: s.note })),
          );
          if (res.success) setRows((prev) => prev.map((r) => (r.id === id ? { ...r, splits: res.splits } : r)));
        });
      }
    }
  }

  // Marking/unmarking a transfer is a decision about the counterparty, not
  // this one row — every row sharing its identity (IBAN when known, else
  // recipient name) flips together, matching the rule's own scope once
  // applied server-side to future imports too.
  async function handleToggleTransfer(recipient: string, markAsTransfer: boolean) {
    const source = rows.find((r) => r.recipient === recipient);
    const iban = source?.counterpartyIban ?? null;
    const key = identityKey({ recipient, counterpartyIban: iban });
    const matches = (r: TransactionRowData) =>
      identityKey({ recipient: r.recipient, counterpartyIban: r.counterpartyIban }) === key;

    const resolvedIds = markAsTransfer
      ? rows.filter((r) => matches(r) && needsReview(r) && !needsReview({ ...r, isTransfer: true })).map((r) => r.id)
      : [];

    setRows((prev) => prev.map((r) => (matches(r) ? { ...r, isTransfer: markAsTransfer } : r)));

    if (resolvedIds.length > 0) {
      flashResolved(resolvedIds, "Marked as transfer", () => handleToggleTransfer(recipient, false));
    }

    if (markAsTransfer) await resolveTransferFlag(recipient, true, iban);
    else await unflagKnownRecipient(recipient, iban);
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // A partial selection clears rather than filling in the rest — the
  // indeterminate checkbox reads as "some selected", and clicking it should
  // resolve that ambiguity by starting over, not by silently selecting
  // everything else.
  function toggleSelectAll() {
    setSelectedIds((prev) =>
      prev.size === 0 ? new Set(visibleRows.map((r) => r.id)) : new Set(),
    );
  }

  async function handleBulkDelete() {
    setDeleting(true);
    const ids = Array.from(selectedIds);
    const res = await deleteTransactions(ids);
    setDeleting(false);
    setConfirmingDelete(false);
    if (res.success) {
      setRows((prev) => prev.filter((r) => !selectedIds.has(r.id)));
      setSelectedIds(new Set());
    } else {
      setError(res.error ?? "Could not delete the selected transactions.");
    }
  }

  // Bulk "Set book": transfers among the selection are left alone.
  async function handleBulkSetBook(bookId: string | null) {
    const targets = rows.filter((r) => selectedIds.has(r.id) && !r.isTransfer);
    if (targets.length === 0) return;
    const ids = targets.map((r) => r.id);
    const previous = new Map(targets.map((r) => [r.id, r.bookId]));
    keepVisible(ids);
    setRows((prev) => prev.map((r) => (previous.has(r.id) ? { ...r, bookId } : r)));
    setSelectedIds(new Set());
    await setTransactionsBook(ids, bookId);
    const bookName = books.find((b) => b.id === bookId)?.name;
    showToast(ids, `${bookName ?? "No book"} set on ${ids.length} transaction${ids.length === 1 ? "" : "s"}`, () => {
      setRows((prev) => prev.map((r) => (previous.has(r.id) ? { ...r, bookId: previous.get(r.id) ?? null } : r)));
      const byBook = new Map<string | null, string[]>();
      previous.forEach((b, id) => byBook.set(b, [...(byBook.get(b) ?? []), id]));
      byBook.forEach((list, b) => void setTransactionsBook(list, b));
    });
  }

  async function handleBulkMarkReviewed() {
    setMarking(true);
    const ids = Array.from(selectedIds);
    keepVisible(ids);
    const res = await markTransactionsReviewed(ids);
    setMarking(false);
    if (res.success) {
      const now = new Date().toISOString();
      setRows((prev) => prev.map((r) => (selectedIds.has(r.id) ? { ...r, reviewedAt: now } : r)));
      setSelectedIds(new Set());
    }
  }

  async function handleConfirmDuplicateReview(decisions: DuplicateDecision[]) {
    setSavingDuplicates(true);
    setDuplicateError(null);
    const res = await confirmDuplicateReview(decisions);
    setSavingDuplicates(false);
    if (!res.success) {
      setDuplicateError(res.error);
      return;
    }

    const deletedIds = new Set(decisions.flatMap((d) => d.deleteIds));
    setRows((prev) => prev.filter((r) => !deletedIds.has(r.id)));
    // Every confirmed group is settled: deleted rows are gone and the kept
    // rows are reviewed, so none of them is offered (or counted) again.
    setDuplicateGroups([]);
    setReviewingDuplicates(false);

    setDuplicateToast(res.deleted === 0 ? "Marked as not duplicates" : `Deleted ${res.deleted}, kept the rest`);
    setTimeout(() => setDuplicateToast(null), 4000);
  }

  const columns = getColumns(showBookFeature);

  return (
    <div className="flex flex-col gap-3" onPointerDownCapture={lockListHeight} onKeyDownCapture={lockListHeight}>
      {isReviewingImport && importContext && (
        <div
          className={`shadow-soft flex items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-colors ${
            justCompleted ? "border-mint bg-mint/10" : "border-border bg-surface"
          }`}
        >
          {justCompleted ? (
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-mint text-white">
                <CheckIcon className="h-3.5 w-3.5" />
              </span>
              <p className="text-[13.5px] font-medium text-foreground">All done — nice work!</p>
            </div>
          ) : (
            <p className="text-[13px] text-muted">
              <span className="font-medium text-foreground">Reviewing:</span> {importContext.accountName}
              {importContext.bookName && ` · ${importContext.bookName}`}
              {formatReviewPeriod(importContext.statementStartDate, importContext.statementEndDate) &&
                ` · ${formatReviewPeriod(importContext.statementStartDate, importContext.statementEndDate)}`}
              {" · "}
              {importCategorized} of {importTotal} categorized
            </p>
          )}
          <Link href="/import" className="shrink-0 text-[13px] font-medium text-violet-600 hover:underline">
            {justCompleted ? "Back to imports" : "Done reviewing"}
          </Link>
        </div>
      )}

      <div className="shadow-soft overflow-clip rounded-xl border border-border bg-surface">
        <div className="border-b border-border">
          <TransactionsToolbar
          accounts={accounts}
          books={books}
          categories={categories}
          filters={filters}
          paydayAnchorDay={paydayAnchorDay}
          onChange={handleFilterChange}
          trailing={
            <ApplyRulesAction
              scope={{ bookId: filters.bookId, accountId: filters.accountId }}
              onApplied={({ changes }) => applyCategoryChanges(changes)}
            />
          }
        />
      </div>

      <ContextStrip
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        count={visibleRows.length}
        needsReviewCount={needsReviewCount}
        needsReviewLabel={needsReviewLabel}
        showOnlyNeedsReview={showOnlyNeedsReview}
        onToggleNeedsReview={() => {
          // One review view at a time, so the list always matches the chip that is on.
          setShowOnlyUnreviewed(false);
          setShowOnlyNeedsBook(false);
          setShowOnlyNeedsReview((v) => !v);
        }}
        unreviewedCount={unreviewedCount}
        showOnlyUnreviewed={showOnlyUnreviewed}
        onToggleUnreviewed={() => {
          setShowOnlyNeedsReview(false);
          setShowOnlyNeedsBook(false);
          setShowOnlyUnreviewed((v) => !v);
        }}
        duplicateCount={duplicateGroups?.reduce((sum, g) => sum + g.transactions.filter((t) => !t.reviewedAt).length, 0) ?? 0}
        duplicateBannerDismissed={duplicateBannerDismissed}
        onReviewDuplicates={() => setReviewingDuplicates(true)}
        onDismissDuplicateBanner={() => setDuplicateBannerDismissed(true)}
        selectedCount={selectedIds.size}
        confirmingDelete={confirmingDelete}
        deleting={deleting}
        marking={marking}
        onStartConfirmDelete={() => setConfirmingDelete(true)}
        onCancelDelete={() => setConfirmingDelete(false)}
        onConfirmDelete={handleBulkDelete}
        onMarkReviewed={handleBulkMarkReviewed}
        books={showBookFeature ? books : []}
        onBulkSetBook={handleBulkSetBook}
        needsBookCount={needsBookCount}
        showOnlyNeedsBook={showOnlyNeedsBook}
        onToggleNeedsBook={() => {
          setShowOnlyNeedsReview(false);
          setShowOnlyUnreviewed(false);
          setShowOnlyNeedsBook((v) => !v);
        }}
        selectedSuggestionCount={rows.filter((r) => selectedIds.has(r.id) && isSuggestion(r)).length}
        viewSuggestionCount={visibleRows.filter(isSuggestion).length}
        onConfirmSuggestions={handleConfirmSuggestions}
      />

      {reviewingDuplicates && duplicateGroups ? (
        <DuplicateReview
          groups={duplicateGroups}
          saving={savingDuplicates}
          error={duplicateError}
          onClose={() => {
            setReviewingDuplicates(false);
            setDuplicateError(null);
          }}
          onConfirm={handleConfirmDuplicateReview}
        />
      ) : (
        <>
          {error && (
            <p className="px-4 py-4 text-sm text-danger" role="alert">
              {error}
            </p>
          )}

          {loading && <p className="px-4 py-3 text-[13px] text-muted">Updating…</p>}

          {visibleRows.length === 0 && !loading ? (
            showOnlyNeedsReview || showOnlyUnreviewed || showOnlyNeedsBook ? (
              <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-mint text-white">
                  <CheckIcon className="h-4 w-4" />
                </span>
                <p className="text-[13.5px] font-medium text-foreground">All caught up</p>
                <p className="text-[12.5px] text-muted">
                  {showOnlyUnreviewed
                    ? "No auto-categorised transactions waiting for review."
                    : showOnlyNeedsBook
                      ? "Every transaction in this period has a book."
                      : "Nothing in this period needs review."}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowOnlyNeedsReview(false);
                    setShowOnlyUnreviewed(false);
                    setShowOnlyNeedsBook(false);
                  }}
                  className="mt-1 text-[13px] font-medium text-violet-600 hover:underline"
                >
                  Show all
                </button>
              </div>
            ) : (
              <p className="px-4 py-12 text-center text-[13px] text-muted">No transactions match these filters.</p>
            )
          ) : (
            <div ref={listRef} className="overflow-x-auto">
              <table className="w-full table-fixed border-collapse text-left">
                <colgroup>
                  {columns.map((col, i) => (
                    <col key={i} style={{ width: col.width }} />
                  ))}
                </colgroup>
                <thead>
                  <tr className="bg-canvas">
                    <th
                      className={`sticky z-10 border-b border-border bg-canvas px-3 py-2 text-center align-middle ${
                        selectedIds.size > 0 ? "top-11" : "top-0"
                      }`}
                    >
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        checked={visibleRows.length > 0 && selectedIds.size === visibleRows.length}
                        onChange={toggleSelectAll}
                        className="h-3.5 w-3.5 rounded border-border accent-[var(--violet-600)]"
                        aria-label="Select all transactions"
                      />
                    </th>
                    {columns.slice(1).map((col) => (
                      <th
                        key={col.label}
                        className={`sticky z-10 truncate border-b border-border bg-canvas px-3 py-2 text-[11px] font-medium tracking-wide text-muted uppercase ${
                          selectedIds.size > 0 ? "top-11" : "top-0"
                        } ${col.align === "right" ? "text-right" : col.align === "center" ? "text-center" : "text-left"}`}
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <TransactionRow
                      key={row.id}
                      row={row}
                      accountName={accountsById.get(row.accountId) ?? "Unknown account"}
                      books={books}
                      categories={categories}
                      showBookColumn={showBookFeature}
                      selected={selectedIds.has(row.id)}
                      onToggleSelect={toggleSelect}
                      onUpdate={handleUpdate}
                      onDelete={handleDeleteRow}
                      onFilterByRecipient={handleFilterByRecipient}
                      onCreateCategory={handleCreateCategory}
                      onUpdateCategory={handleUpdateCategory}
                      onOfferBookRule={handleOfferBookRule}
                      onOfferCategoryRule={handleOfferCategoryRule}
                      onSplitsChanged={handleSplitsChanged}
                      onToggleTransfer={handleToggleTransfer}
                      onConfirmSuggestion={handleConfirmSuggestion}
                      updated={
                        touchedIds.has(row.id) &&
                        ((showOnlyNeedsReview && !needsReview(row)) ||
                          (showOnlyNeedsBook && !needsBook(row)) ||
                          (showOnlyUnreviewed && !isSuggestion(row)))
                      }
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      </div>

      {duplicateToast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2" style={{ animation: "fade-in-up 0.25s ease-out" }} role="status">
          <div className="shadow-soft rounded-full bg-ink-solid px-4 py-2.5 text-[13px] text-white">{duplicateToast}</div>
        </div>
      )}

      {reviewToast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2" style={{ animation: "fade-in-up 0.25s ease-out" }}>
          <div className="shadow-soft flex items-center gap-3 rounded-full bg-ink-solid px-4 py-2.5 text-[13px] text-white">
            <span>{reviewToast.message}</span>
            <button type="button" onClick={handleUndoToast} className="font-medium text-violet-300 hover:text-white">
              Undo
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function toRowPatch(updates: {
  description?: string;
  categoryId?: string | null;
  categorySource?: "manual" | "auto" | null;
  reviewedAt?: string | null;
  isRecurring?: boolean;
  bookId?: string | null;
}): Partial<TransactionRowData> {
  const patch: Partial<TransactionRowData> = {};
  if (updates.description !== undefined) patch.description = updates.description;
  if (updates.categoryId !== undefined) patch.categoryId = updates.categoryId;
  if (updates.categorySource !== undefined) patch.categorySource = updates.categorySource;
  if (updates.reviewedAt !== undefined) patch.reviewedAt = updates.reviewedAt;
  if (updates.isRecurring !== undefined) patch.isRecurring = updates.isRecurring;
  if (updates.bookId !== undefined) patch.bookId = updates.bookId;
  return patch;
}
