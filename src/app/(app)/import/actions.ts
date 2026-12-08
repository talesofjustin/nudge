"use server";

import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import type { AccountType, SavedColumnMapping } from "@/lib/supabase/database.types";
import { IMPORT_CHECKS, type ImportFlag } from "@/lib/import-checks";
import { identityKey, normalizeIban } from "@/lib/counterparty-identity";
import {
  markDuplicates,
  type ExistingEntry,
  type ImportRow,
  type ImportSubmitRow,
} from "@/lib/import-matching";
import { buildRecipientBookRuleMap, buildRecipientCategoryRuleMap, resolveBookId } from "@/lib/book-resolution";
import { recomputeRecurringGroups } from "@/lib/recurring";

export type ImportAccountOption = {
  id: string;
  name: string;
  type: AccountType;
  columnMapping: SavedColumnMapping | null;
  // Digits-only statement contract number (PDF imports); null until a
  // statement for this account has been confirmed once.
  contractNumber: string | null;
};

// Account selection is the first step now — a plain list, no inline
// creation (that lives in Settings' Add Account dialog).
export async function getImportAccounts(): Promise<ImportAccountOption[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const withContract = await supabase
    .from("accounts")
    .select("id, name, type, column_mapping, contract_number")
    .order("created_at", { ascending: true });
  if (!withContract.error) {
    return (withContract.data ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      columnMapping: a.column_mapping,
      contractNumber: a.contract_number,
    }));
  }

  // contract_number comes from a newer migration; until it's applied the
  // account list must still load (PDF contract matching just can't remember).
  console.warn("[import] contract_number column unavailable:", withContract.error.message);
  const { data } = await supabase
    .from("accounts")
    .select("id, name, type, column_mapping")
    .order("created_at", { ascending: true });
  return (data ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    columnMapping: a.column_mapping,
    contractNumber: null,
  }));
}

// Remembers which account a statement contract belongs to, so the next PDF
// for that card matches without asking.
export async function saveAccountContractNumber(
  accountId: string,
  contractNumber: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "You must be logged in." };

  const digits = contractNumber.replace(/\D/g, "");
  if (!digits) return { success: false, error: "That contract number is empty." };

  const { error } = await supabase
    .from("accounts")
    .update({ contract_number: digits })
    .eq("id", accountId)
    .eq("user_id", user.id);
  if (error) {
    console.error("[import] could not save contract number:", error);
    return { success: false, error: error.message };
  }
  return { success: true };
}

// The monthly card payment comes from the user's own current account, so
// that account's IBAN is marked as an own-account counterparty: transactions
// with it are then treated as transfers (no category, outside income and
// expense totals) by the existing known-recipients logic. An earlier
// decision by the user about that IBAN (either way) is never overwritten.
export async function markOwnAccountTransfer(
  iban: string,
  label: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "You must be logged in." };

  const { error } = await supabase
    .from("known_recipients")
    .upsert(
      { user_id: user.id, recipient: label, counterparty_iban: normalizeIban(iban), is_own_account: true },
      { onConflict: "user_id,identity_key", ignoreDuplicates: true },
    );
  if (error) {
    console.error("[import] could not mark own account:", error);
    return { success: false, error: error.message };
  }
  return { success: true };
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

// PostgREST caps a single response at 1000 rows, so an account with a long
// history would silently under-report existing rows (and let duplicates
// through) if read in one query — page through the whole date window.
async function fetchExistingEntries(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  accountId: string,
  rows: ImportRow[],
): Promise<ExistingEntry[]> {
  const dates = rows.map((r) => r.date.slice(0, 10)).sort();
  if (dates.length === 0) return [];
  const entries: ExistingEntry[] = [];
  const PAGE = 1000;
  // bank_reference comes from a newer migration; until it's applied, fall
  // back to matching without it rather than failing the whole review.
  let withReference = true;

  for (let from = 0; ; from += PAGE) {
    const columns = withReference
      ? "occurred_at, amount, recipient, counterparty_iban, has_precise_time, bank_reference"
      : "occurred_at, amount, recipient, counterparty_iban, has_precise_time";
    const { data, error } = await supabase
      .from("transactions")
      .select(columns)
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .gte("occurred_at", dates[0])
      .lte("occurred_at", `${dates[dates.length - 1]}T23:59:59`)
      .order("occurred_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      if (withReference && (error.code === "42703" || error.code === "PGRST204")) {
        console.warn("[import] bank_reference column missing — matching without it:", error.message);
        withReference = false;
        from -= PAGE;
        continue;
      }
      throw new Error(`Could not check existing transactions: ${error.message}`);
    }
    const page = (data ?? []) as unknown as {
      occurred_at: string;
      amount: number;
      recipient: string | null;
      counterparty_iban: string | null;
      has_precise_time: boolean;
      bank_reference?: string | null;
    }[];
    for (const t of page) {
      entries.push({
        occurredAt: t.occurred_at,
        hasPreciseTime: t.has_precise_time,
        amount: t.amount,
        recipient: t.recipient,
        counterpartyIban: t.counterparty_iban,
        bankReference: t.bank_reference ?? null,
      });
    }
    if (page.length < PAGE) break;
  }
  return entries;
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

  const [existingEntries, { data: rules }, { data: categories }] = await Promise.all([
    fetchExistingEntries(supabase, user.id, accountId, rows),
    supabase.from("recipient_category_rules").select("recipient, counterparty_iban, category_id").eq("user_id", user.id),
    supabase.from("categories").select("id, name").eq("user_id", user.id),
  ]);

  const ruleMap = buildRecipientCategoryRuleMap(
    (rules ?? []).map((r) => ({ recipient: r.recipient, counterpartyIban: r.counterparty_iban, categoryId: r.category_id })),
  );
  const categoryNameById = new Map((categories ?? []).map((c) => [c.id, c.name]));

  const duplicates = markDuplicates(rows, existingEntries);

  return rows.map((row, i) => {
    const key = identityKey({ recipient: row.recipient, counterpartyIban: row.counterpartyIban });
    // A rule saved under the full original text still applies.
    const originalKey = row.originalRecipient
      ? identityKey({ recipient: row.originalRecipient, counterpartyIban: row.counterpartyIban })
      : null;
    const resolvedCategoryId = key ? (ruleMap.get(key) ?? (originalKey ? ruleMap.get(originalKey) : null) ?? null) : null;
    return {
      isDuplicate: duplicates[i],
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
      // Every row of the file that was not imported, split by why;
      // count + the three below always equals the rows in the file.
      skippedCount: number;
      alreadyImportedCount: number;
      deselectedCount: number;
      rejectedCount: number;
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
  rows: ImportSubmitRow[],
  filename: string | null,
  rejectedCount: number,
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
  // rather than duplicating the ones that already made it in. All of the
  // file's valid rows arrive (ticked or not), so identical rows are counted
  // against the database over the whole file; a ticked row the review step
  // had flagged as already imported is a deliberate override and is kept.
  const existingEntries = await fetchExistingEntries(supabase, user.id, accountId, rows);
  const isDuplicate = markDuplicates(rows, existingEntries);
  const toWrite: ImportSubmitRow[] = [];
  let alreadyImportedCount = 0;
  let deselectedCount = 0;
  rows.forEach((row, i) => {
    // A row the review step flagged as already imported is reported as such
    // whether or not it was ticked; "left out" is only for new rows the
    // user deliberately unticked.
    if (!row.selected) {
      if (isDuplicate[i]) alreadyImportedCount++;
      else deselectedCount++;
    } else if (isDuplicate[i] && !row.overrideDuplicate) alreadyImportedCount++;
    else toWrite.push(row);
  });
  const effectiveSkipped = rejectedCount + alreadyImportedCount + deselectedCount;
  const summary = {
    skippedCount: effectiveSkipped,
    alreadyImportedCount,
    deselectedCount,
    rejectedCount,
  };

  if (toWrite.length === 0) {
    return {
      success: true,
      count: 0,
      accountName: account.name,
      ...summary,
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
    const cleanCounterparty = { recipient: row.recipient, counterpartyIban: row.counterpartyIban };
    const key = identityKey(cleanCounterparty);
    // Rules saved under the full original text (before names were cleaned)
    // keep working: they are used when no rule exists for the clean name.
    const originalCounterparty = row.originalRecipient
      ? { recipient: row.originalRecipient, counterpartyIban: row.counterpartyIban }
      : null;
    const originalKey = originalCounterparty ? identityKey(originalCounterparty) : null;
    const counterparty =
      originalCounterparty && originalKey && key && !bookRuleMap.has(key) && bookRuleMap.has(originalKey)
        ? originalCounterparty
        : cleanCounterparty;
    const overrideBook = key ? bookOverrides[key] : undefined;
    const resolvedBook = resolveBookId({
      transactionBookId: overrideBook ?? null,
      counterparty,
      accountDefaultBookId: account.default_book_id,
      recipientRules: bookRuleMap,
    });
    const resolvedCategory = key ? (categoryRuleMap.get(key) ?? (originalKey ? categoryRuleMap.get(originalKey) : null) ?? null) : null;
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
      raw_description: row.rawDescription ?? row.description,
      occurred_at: row.date,
      has_precise_time: row.hasPreciseTime,
      recurring_reference: row.recurringReference,
      bank_reference: row.bankReference,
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
    ...summary,
    statementStartDate,
    statementEndDate,
  };
}

export async function importTransactions(
  accountId: string,
  rows: ImportSubmitRow[],
  filename: string | null,
  rejectedCount: number,
  bookOverrides: Record<string, string>,
): Promise<ImportResult> {
  try {
    return await runImport(accountId, rows, filename, rejectedCount, bookOverrides);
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
