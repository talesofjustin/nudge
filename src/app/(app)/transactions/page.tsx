import { createClient } from "@/lib/supabase/server";
import { withCategoryBooks } from "@/lib/load-categories";
import { getPresetRange } from "@/lib/date-presets";
import { getUserSettings } from "@/lib/user-settings";
import { applyImportPeriod, parseFiltersFromParams, type SearchParamsInput } from "@/lib/transaction-filters";
import { getFilteredTransactions } from "@/app/(app)/transactions/actions";
import { TransactionsView } from "@/components/transactions/transactions-view";
import { ReactiveBookSuggestion } from "@/components/transactions/reactive-book-suggestion";
import { PageHeader } from "@/components/ui/page-header";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsInput>;
}) {
  const supabase = await createClient();
  const [params, settings] = await Promise.all([searchParams, getUserSettings()]);

  const defaultRange = getPresetRange("month", settings.paydayAnchorDay);
  let filters = parseFiltersFromParams(params, defaultRange);

  // Scoped to one import: show that import's own period (see applyImportPeriod).
  if (filters.importId) {
    const { data: imp } = await supabase
      .from("imports")
      .select("statement_start_date, statement_end_date")
      .eq("id", filters.importId)
      .maybeSingle();
    filters = applyImportPeriod(
      filters,
      params,
      imp ? { start: imp.statement_start_date, end: imp.statement_end_date } : null,
    );
  }

  const [{ data: accounts }, { data: books }, { data: categories }, transactionsResult] =
    await Promise.all([
      supabase
        .from("accounts")
        .select("id, name")
        .order("created_at", { ascending: true }),
      supabase
        .from("books")
        .select("id, name")
        .order("created_at", { ascending: true }),
      supabase
        .from("categories")
        .select("id, name, color, icon, kind")
        .order("sort_order", { ascending: true }),
      getFilteredTransactions({
        bookId: filters.bookId,
        accountId: filters.accountId,
        categoryIds: filters.categoryIds,
        amountMin: filters.amountMin.trim() ? Number(filters.amountMin) : null,
        amountMax: filters.amountMax.trim() ? Number(filters.amountMax) : null,
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
        recipient: filters.recipient,
        importId: filters.importId,
      }),
    ]);

  const initialRows = transactionsResult.success ? transactionsResult.rows : [];

  // When arriving scoped to a specific import (the review-queue flow),
  // fetch that import's own metadata for the persistent "Reviewing: ..."
  // header — the filter only carries the id, not anything displayable.
  const importContext = filters.importId
    ? await (async () => {
        const { data: imp } = await supabase
          .from("imports")
          .select("id, account_id, book_id, statement_start_date, statement_end_date")
          .eq("id", filters.importId!)
          .maybeSingle();
        if (!imp) return null;
        const accountName = (accounts ?? []).find((a) => a.id === imp.account_id)?.name ?? "Unknown account";
        const bookName = imp.book_id ? ((books ?? []).find((b) => b.id === imp.book_id)?.name ?? null) : null;
        return {
          accountName,
          bookName,
          statementStartDate: imp.statement_start_date,
          statementEndDate: imp.statement_end_date,
        };
      })()
    : null;

  // Reactive introduction (section 14): only offered pre-books, only once
  // there are enough accounts for a split to plausibly matter, and never
  // again after a dismissal.
  const showBookSuggestion =
    (books?.length ?? 0) <= 1 && (accounts?.length ?? 0) >= 2 && !settings.bookSuggestionDismissed;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Transactions" subtitle="All your imported transactions, most recent first." />

      {showBookSuggestion && <ReactiveBookSuggestion />}

      <TransactionsView
        accounts={accounts ?? []}
        books={books ?? []}
        categories={await withCategoryBooks(supabase, categories)}
        initialRows={initialRows}
        initialFilters={filters}
        paydayAnchorDay={settings.paydayAnchorDay}
        importContext={importContext}
      />
    </div>
  );
}
