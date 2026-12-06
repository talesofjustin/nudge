"use server";

import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import type { AccountType, SavedColumnMapping } from "@/lib/supabase/database.types";
import { IMPORT_CHECKS, type ImportFlag } from "@/lib/import-checks";
import { identityKey, transactionMatchKey } from "@/lib/counterparty-identity";
import { buildRecipientBookRuleMap, buildRecipientCategoryRuleMap, resolveBookId } from "@/lib/book-resolution";
import { recomputeRecurringGroups } from "@/lib/recurring";

export type ImportRow = {
  date: string;
  amount: number;
  recipient: string | null;
  description: string | null;
  counterpartyIban: string | null;
  hasPreciseTime: boolean;
  recurringReference: string | null;
};

export type ImportAccountOption = {
  id: string;
  name: string;
  type: AccountType;
  columnMapping: SavedColumnMapping | null;
};

// Account selection is the first step now — a plain list, no inline
// creation (that lives in Settings' Add Account dialog).
export async function getImportAccounts(): Promise<ImportAccountOption[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data } = await supabase
    .from("accounts")
    .select("id, name, type, column_mapping")
    .order("created_at", { ascending: true });

  return (data ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    columnMapping: a.column_mapping,
  }));
}

export async function saveColumnMapping(
  accountId: string,
  mapping: SavedColumnMapping,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error } = await supabase
    .from("accounts")
    .update({ column_mapping: mapping })
    .eq("id", accountId)
    .eq("user_id", user.id);

  return { success: !error };
}

function rowKey(row: {
  date: string;
  amount: number;
  recipient: string | null;
  counterpartyIban?: string | null;
  hasPreciseTime: boolean;
}): string {
  return transactionMatchKey({
    occurredAt: row.date,
    hasPreciseTime: row.hasPreciseTime,
    amount: row.amount,
    recipient: row.recipient,
    counterpartyIban: row.counterpartyIban,
  });
}

// PostgREST caps a single response at 1000 rows, so an account with a long
// history would silently under-report existing rows (and let duplicates
// through) if read in one query — page through the whole date window.
async function fetchExistingKeys(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  accountId: string,
  rows: ImportRow[],
): Promise<Set<string>> {
  const dates = rows.map((r) => r.date.slice(0, 10)).sort();
  const keys = new Set<string>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("transactions")
      .select("occurred_at, amount, recipient, counterparty_iban, has_precise_time")
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .gte("occurred_at", dates[0])
      .lte("occurred_at", `${dates[dates.length - 1]}T23:59:59`)
      .order("occurred_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not check existing transactions: ${error.message}`);
    for (const t of data ?? []) {
      keys.add(
        rowKey({
          date: t.occurred_at,
          amount: t.amount,
          recipient: t.recipient,
          counterpartyIban: t.counterparty_iban,
          hasPreciseTime: t.has_precise_time,
        }),
      );
    }
    if ((data?.length ?? 0) < PAGE) break;
  }
  return keys;
}

export type RowPreview = {
  isDuplicate: boolean;
  resolvedCategoryId: string | null;
  resolvedCategoryName: string | null;
};

// Row-level dedup (against this account's existing transactions) plus a
// preview of which category a row would be auto-assigned from an existing
// recipient rule, so the review table can show a subtle "auto" indicator
// before anything is actually imported.
export async function previewImportRows(
  accountId: string,
  rows: ImportRow[],
): Promise<RowPreview[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || rows.length === 0) return rows.map(() => ({ isDuplicate: false, resolvedCategoryId: null, resolvedCategoryName: null }));

  const [existingKeys, { data: rules }, { data: categories }] = await Promise.all([
    fetchExistingKeys(supabase, user.id, accountId, rows),
    supabase.from("recipient_category_rules").select("recipient, counterparty_iban, category_id").eq("user_id", user.id),
    supabase.from("categories").select("id, name").eq("user_id", user.id),
  ]);

  const ruleMap = buildRecipientCategoryRuleMap(
    (rules ?? []).map((r) => ({ recipient: r.recipient, counterpartyIban: r.counterparty_iban, categoryId: r.category_id })),
  );
  const categoryNameById = new Map((categories ?? []).map((c) => [c.id, c.name]));

  return rows.map((row) => {
    const key = identityKey({ recipient: row.recipient, counterpartyIban: row.counterpartyIban });
    const resolvedCategoryId = key ? (ruleMap.get(key) ?? null) : null;
    return {
      isDuplicate: existingKeys.has(rowKey(row)),
      resolvedCategoryId,
      resolvedCategoryName: resolvedCategoryId ? (categoryNameById.get(resolvedCategoryId) ?? null) : null,
    };
  });
}

export async function runImportChecks(
  accountId: string,
  rows: ImportRow[],
): Promise<{ flags: ImportFlag[] }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { flags: [] };

  const ctx = { rows, accountId, userId: user.id };
  const results = await Promise.all(IMPORT_CHECKS.map((check) => check.run(ctx)));
  return { flags: results.flat() };
}

export type ImportResult =
  | {
      success: true;
      count: number;
      accountName: string;
      skippedCount: number;
      statementStartDate: string | null;
      statementEndDate: string | null;
    }
  | { success: false; error: string };

// `bookOverrides` carries per-recipient answers from the review step's
// book-assignment flag (normalized recipient -> book id) — these apply to
// this import only; whether they also become a permanent rule is a
// separate, explicit "remember this" action the review step triggers
// itself before calling this.
async function runImport(
  accountId: string,
  rows: ImportRow[],
  filename: string | null,
  skippedCount: number,
  bookOverrides: Record<string, string>,
): Promise<ImportResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "You must be logged in to import transactions." };
  }
  if (rows.length === 0) {
    return { success: false, error: "No transactions selected to import." };
  }

  const { data: account, error: accountError } = await supabase
    .from("accounts")
    .select("id, name, default_book_id")
    .eq("id", accountId)
    .single();
  if (accountError || !account) {
    return { success: false, error: "That account could not be found." };
  }

  const [{ data: bookRules }, { data: categoryRules }] = await Promise.all([
    supabase.from("recipient_book_rules").select("recipient, counterparty_iban, book_id").eq("user_id", user.id),
    supabase.from("recipient_category_rules").select("recipient, counterparty_iban, category_id").eq("user_id", user.id),
  ]);
  const bookRuleMap = buildRecipientBookRuleMap(
    (bookRules ?? []).map((r) => ({ recipient: r.recipient, counterpartyIban: r.counterparty_iban, bookId: r.book_id })),
  );
  const categoryRuleMap = buildRecipientCategoryRuleMap(
    (categoryRules ?? []).map((r) => ({ recipient: r.recipient, counterpartyIban: r.counterparty_iban, categoryId: r.category_id })),
  );

  const dates = rows.map((r) => r.date).sort();
  const statementStartDate = dates[0]?.slice(0, 10) ?? null;
  const statementEndDate = dates[dates.length - 1]?.slice(0, 10) ?? null;

  // Re-checked here, not just in the review step's preview: if an earlier
  // attempt failed halfway, a retry must write only the rows still missing
  // rather than duplicating the ones that already made it in.
  const existingKeys = await fetchExistingKeys(supabase, user.id, accountId, rows);
  // Only rows already in the database count as duplicates: identical rows
  // within one file (two same-day, same-amount purchases) are legitimate.
  const toWrite = rows.filter((row) => !existingKeys.has(rowKey(row)));
  const alreadyPresent = rows.length - toWrite.length;
  const effectiveSkipped = skippedCount + alreadyPresent;

  if (toWrite.length === 0) {
    return {
      success: true,
      count: 0,
      accountName: account.name,
      skippedCount: effectiveSkipped,
      statementStartDate,
      statementEndDate,
    };
  }

  // Inserted first (not as a best-effort history log after the fact) so
  // its id exists to stamp onto every transaction row below — that's what
  // lets the import-review queue identify exactly which transactions
  // belong to this batch, rather than an ambiguous account+date-range
  // guess that breaks when two imports for the same account overlap.
  const { data: importRow, error: importError } = await supabase
    .from("imports")
    .insert({
      user_id: user.id,
      account_id: accountId,
      book_id: account.default_book_id,
      filename,
      row_count: toWrite.length,
      skipped_count: effectiveSkipped,
      statement_start_date: statementStartDate,
      statement_end_date: statementEndDate,
    })
    .select("id")
    .single();

  if (importError || !importRow) {
    console.error("[import] could not record import:", importError);
    return {
      success: false,
      error: `Could not record this import (${importError?.message ?? "unknown error"}). No transactions were written.`,
    };
  }

  const records = toWrite.map((row) => {
    const counterparty = { recipient: row.recipient, counterpartyIban: row.counterpartyIban };
    const key = identityKey(counterparty);
    const overrideBook = key ? bookOverrides[key] : undefined;
    const resolvedBook = resolveBookId({
      transactionBookId: overrideBook ?? null,
      counterparty,
      accountDefaultBookId: account.default_book_id,
      recipientRules: bookRuleMap,
    });
    const resolvedCategory = key ? (categoryRuleMap.get(key) ?? null) : null;
    return {
      user_id: user.id,
      account_id: accountId,
      book_id: resolvedBook,
      category_id: resolvedCategory,
      category_source: resolvedCategory ? ("auto" as const) : null,
      reviewed_at: null,
      amount: row.amount,
      recipient: row.recipient,
      counterparty_iban: row.counterpartyIban,
      description: row.description,
      raw_description: row.description,
      occurred_at: row.date,
      has_precise_time: row.hasPreciseTime,
      recurring_reference: row.recurringReference,
      import_id: importRow.id,
      is_recurring: false,
    };
  });

  // Batched so one oversized request can't time out or hit a payload limit
  // and take the whole import with it; `written` is what makes a partial
  // failure reportable (and retryable — see the re-check above).
  const BATCH_SIZE = 100;
  let written = 0;
  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const { error: insertError } = await supabase.from("transactions").insert(records.slice(i, i + BATCH_SIZE));
    if (insertError) {
      console.error(`[import] batch starting at row ${i} failed:`, insertError);
      if (written === 0) {
        await supabase.from("imports").delete().eq("id", importRow.id).eq("user_id", user.id);
      } else {
        await supabase.from("imports").update({ row_count: written }).eq("id", importRow.id).eq("user_id", user.id);
      }
      return {
        success: false,
        error: `Import failed: ${insertError.message}. ${written} of ${records.length} new transactions were written, ${records.length - written} were not. You can retry — rows already imported are skipped automatically.`,
      };
    }
    written += Math.min(BATCH_SIZE, records.length - i);
  }

  // New rows can extend or newly reveal a recurring pattern, so groups are
  // recomputed — but after the response, so a slow recompute (or its
  // failure) can never make a completed import look like it failed.
  after(async () => {
    try {
      await recomputeRecurringGroups(user.id);
    } catch (err) {
      console.error("[import] recurring recompute failed:", err);
    }
  });

  return {
    success: true,
    count: written,
    accountName: account.name,
    skippedCount: effectiveSkipped,
    statementStartDate,
    statementEndDate,
  };
}

export async function importTransactions(
  accountId: string,
  rows: ImportRow[],
  filename: string | null,
  skippedCount: number,
  bookOverrides: Record<string, string>,
): Promise<ImportResult> {
  try {
    return await runImport(accountId, rows, filename, skippedCount, bookOverrides);
  } catch (err) {
    console.error("[import] unexpected failure:", err);
    return {
      success: false,
      error: `Import failed unexpectedly: ${err instanceof Error ? err.message : "unknown error"}. Some rows may not have been written — retrying is safe, existing rows are skipped.`,
    };
  }
}

// Removes a stale import history entry (e.g. after the transactions it
// logged were deleted separately) — does not touch any transactions.
export async function deleteImportHistoryEntry(
  id: string,
): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "You must be logged in." };
  }

  const { error } = await supabase.from("imports").delete().eq("id", id).eq("user_id", user.id);

  if (error) {
    return { success: false, error: error.message };
  }
  return { success: true };
}
