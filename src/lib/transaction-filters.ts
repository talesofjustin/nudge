import type { DatePreset } from "@/lib/date-presets";

export type FiltersState = {
  period: DatePreset | "custom";
  dateFrom: string;
  dateTo: string;
  bookId: string | null;
  accountId: string | null;
  categoryIds: string[];
  amountMin: string;
  amountMax: string;
  recipient: string | null;
  // Scopes to exactly one import batch (the review-queue flow) —
  // deliberately separate from bookId/accountId/date range, since two
  // imports for the same account can have overlapping date ranges and
  // only the import id disambiguates which rows belong to which.
  importId: string | null;
};

export type SearchParamsInput = { [key: string]: string | string[] | undefined };

const VALID_PERIODS = ["month", "quarter", "year", "custom"] as const;

function firstValue(v: string | string[] | undefined): string | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

// Both `period` (which preset button is highlighted) and the resolved
// `from`/`to` dates are stored in the URL: `period` drives the UI, while
// `from`/`to` make the link a stable, bookmarkable snapshot rather than a
// rolling "whatever today's month is" range.
export function parseFiltersFromParams(
  params: SearchParamsInput,
  defaultRange: { from: string; to: string },
): FiltersState {
  const rawPeriod = firstValue(params.period);
  const period = (VALID_PERIODS as readonly string[]).includes(rawPeriod ?? "")
    ? (rawPeriod as FiltersState["period"])
    : "month";

  const categoriesRaw = firstValue(params.categories);

  return {
    period,
    dateFrom: firstValue(params.from) ?? defaultRange.from,
    dateTo: firstValue(params.to) ?? defaultRange.to,
    bookId: firstValue(params.book),
    accountId: firstValue(params.account),
    categoryIds: categoriesRaw ? categoriesRaw.split(",").filter(Boolean) : [],
    amountMin: firstValue(params.amountMin) ?? "",
    amountMax: firstValue(params.amountMax) ?? "",
    recipient: firstValue(params.recipient),
    importId: firstValue(params.import),
  };
}

export function filtersToSearchParams(filters: FiltersState): URLSearchParams {
  const params = new URLSearchParams();
  params.set("period", filters.period);
  params.set("from", filters.dateFrom);
  params.set("to", filters.dateTo);
  if (filters.bookId) params.set("book", filters.bookId);
  if (filters.accountId) params.set("account", filters.accountId);
  if (filters.categoryIds.length > 0) params.set("categories", filters.categoryIds.join(","));
  if (filters.amountMin) params.set("amountMin", filters.amountMin);
  if (filters.amountMax) params.set("amountMax", filters.amountMax);
  if (filters.recipient) params.set("recipient", filters.recipient);
  if (filters.importId) params.set("import", filters.importId);
  return params;
}

// Arriving from the Import page scoped to one import, the default
// "this month" range would hide older statements. Unless the link carries an
// explicit range, switch to that import's own period (shown as a custom range
// in the period control, still changeable). Normal visits are untouched.
export function applyImportPeriod(
  filters: FiltersState,
  params: SearchParamsInput,
  importPeriod: { start: string | null; end: string | null } | null,
): FiltersState {
  if (!filters.importId || !importPeriod?.start || !importPeriod.end) return filters;
  if (firstValue(params.from) || firstValue(params.to) || firstValue(params.period)) return filters;
  return { ...filters, period: "custom", dateFrom: importPeriod.start, dateTo: importPeriod.end };
}
