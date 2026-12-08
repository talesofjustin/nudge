"use server";

import { createClient } from "@/lib/supabase/server";
import { clusterByIdentifiers, explainMatch } from "@/lib/duplicate-matching";
import { buildOwnAccountSet, isTransferRecipient, normalizeRecipient } from "@/lib/known-recipients";
import { identityKey, normalizeIban, transactionMatchKey } from "@/lib/counterparty-identity";
import { upsertUserSettings } from "@/lib/user-settings";
import { setTransactionRecurring } from "@/lib/recurring";
import type { TransactionSplitData } from "@/app/(app)/transactions/split-actions";
import type { CategoryKind } from "@/lib/supabase/database.types";

export async function dismissBookSuggestion(): Promise<{ success: boolean }> {
  return upsertUserSettings({ bookSuggestionDismissed: true });
}

export type TransactionFilters = {
  bookId: string | null;
  accountId: string | null;
  categoryIds: string[];
  amountMin: number | null;
  amountMax: number | null;
  dateFrom: string | null;
  dateTo: string | null;
  recipient: string | null;
  importId: string | null;
};

export type TransactionRowData = {
  id: string;
  accountId: string;
  categoryId: string | null;
  categorySource: "manual" | "auto" | null;
  reviewedAt: string | null;
  bookId: string | null;
  amount: number;
  recipient: string | null;
  counterpartyIban: string | null;
  description: string | null;
  rawDescription: string | null;
  occurredAt: string;
  hasPreciseTime: boolean;
  isRecurring: boolean;
  recurringTypicalAmount: number | null;
  isRecurringOutlier: boolean;
  isTransfer: boolean;
  splits: TransactionSplitData[];
};

const OUTLIER_THRESHOLD = 0.25;

export async function getFilteredTransactions(
  filters: TransactionFilters,
): Promise<{ success: true; rows: TransactionRowData[] } | { success: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "You must be logged in." };
  }

  let query = supabase
    .from("transactions")
    .select(
      "id, account_id, category_id, category_source, reviewed_at, book_id, amount, recipient, counterparty_iban, description, raw_description, occurred_at, has_precise_time, is_recurring, recurring_group_id",
    )
    // `id` breaks ties: a statement without times gives many rows the same
    // occurred_at, and Postgres returns ties in physical order — which an
    // UPDATE changes, so a row would hop to the front of its tie group
    // after any edit followed by a refetch.
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: true });

  if (filters.bookId) query = query.eq("book_id", filters.bookId);
  if (filters.accountId) query = query.eq("account_id", filters.accountId);
  if (filters.categoryIds.length > 0) query = query.in("category_id", filters.categoryIds);
  if (filters.amountMin !== null) query = query.gte("amount", filters.amountMin);
  if (filters.amountMax !== null) query = query.lte("amount", filters.amountMax);
  if (filters.dateFrom) query = query.gte("occurred_at", filters.dateFrom);
  if (filters.dateTo) query = query.lte("occurred_at", filters.dateTo);
  if (filters.recipient) query = query.ilike("recipient", filters.recipient);
  if (filters.importId) query = query.eq("import_id", filters.importId);

  const [{ data, error }, ownAccountSet, { data: recurringGroups }] = await Promise.all([
    query,
    getOwnAccountSet(supabase, user.id),
    supabase.from("recurring_groups").select("id, typical_amount").eq("user_id", user.id),
  ]);

  if (error) {
    return { success: false, error: error.message };
  }

  const typicalAmountByGroup = new Map((recurringGroups ?? []).map((g) => [g.id, g.typical_amount]));

  const txIds = (data ?? []).map((row) => row.id);
  const { data: splitRows } =
    txIds.length > 0
      ? await supabase
          .from("transaction_splits")
          .select("id, transaction_id, category_id, book_id, amount, note")
          .in("transaction_id", txIds)
          .order("sort_order", { ascending: true })
      : { data: [] };
  const splitsByTx = new Map<string, TransactionSplitData[]>();
  for (const s of splitRows ?? []) {
    const list = splitsByTx.get(s.transaction_id) ?? [];
    list.push({ id: s.id, categoryId: s.category_id, bookId: s.book_id, amount: s.amount, note: s.note });
    splitsByTx.set(s.transaction_id, list);
  }

  return {
    success: true,
    rows: (data ?? []).map((row) => {
      const typical = row.recurring_group_id ? (typicalAmountByGroup.get(row.recurring_group_id) ?? null) : null;
      const isOutlier =
        typical !== null && typical !== 0 && Math.abs(row.amount - typical) / Math.abs(typical) > OUTLIER_THRESHOLD;
      return {
        id: row.id,
        accountId: row.account_id,
        categoryId: row.category_id,
        categorySource: row.category_source,
        reviewedAt: row.reviewed_at,
        bookId: row.book_id,
        amount: row.amount,
        recipient: row.recipient,
        counterpartyIban: row.counterparty_iban,
        description: row.description,
        rawDescription: row.raw_description,
        occurredAt: row.occurred_at,
        hasPreciseTime: row.has_precise_time,
        isRecurring: row.is_recurring,
        recurringTypicalAmount: typical,
        isRecurringOutlier: isOutlier,
        isTransfer: isTransferRecipient({ recipient: row.recipient, counterpartyIban: row.counterparty_iban }, ownAccountSet),
        splits: splitsByTx.get(row.id) ?? [],
      };
    }),
  };
}

async function getOwnAccountSet(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<Set<string>> {
  const { data } = await supabase
    .from("known_recipients")
    .select("recipient, counterparty_iban, is_own_account")
    .eq("user_id", userId);
  return buildOwnAccountSet(
    (data ?? []).map((r) => ({ recipient: r.recipient, counterpartyIban: r.counterparty_iban, isOwnAccount: r.is_own_account })),
  );
}

export type KnownRecipientData = { recipient: string; counterpartyIban: string | null; isOwnAccount: boolean };

// Only recipients actively flagged as own-account — the Settings management
// list is "recipients currently treated as transfers", not every recipient
// the user has ever made a decision about.
export async function getKnownRecipients(): Promise<KnownRecipientData[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return [];

  const { data } = await supabase
    .from("known_recipients")
    .select("recipient, counterparty_iban, is_own_account")
    .eq("user_id", user.id)
    .eq("is_own_account", true)
    .order("recipient", { ascending: true });

  return (data ?? []).map((r) => ({
    recipient: r.recipient,
    counterpartyIban: r.counterparty_iban,
    isOwnAccount: r.is_own_account,
  }));
}

// Called from the import review step's transfer-detection flag when the
// user answers "should these count toward income/expense totals?" — no
// (true, excluded) or yes (false, counted normally) — either way, a row is
// left behind so that counterparty isn't asked about again on future
// imports. Leaving one unresolved in the review step simply never calls
// this, so it's re-evaluated next import. Unlike Settings' full "unflag"
// below, this never deletes a row.
export async function resolveTransferFlag(
  recipient: string,
  isOwnAccount: boolean,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { success: false };

  const { error } = await supabase
    .from("known_recipients")
    .upsert(
      { user_id: user.id, recipient, counterparty_iban: counterpartyIban, is_own_account: isOwnAccount },
      { onConflict: "user_id,identity_key" },
    );
  return { success: !error };
}

// Called from Settings — a full reset. Deletes the row entirely, so this
// counterparty is eligible to be flagged again by a future import.
export async function unflagKnownRecipient(
  recipient: string,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { success: false };

  const key = identityKey({ recipient, counterpartyIban });
  if (!key) return { success: false };

  const { error } = await supabase
    .from("known_recipients")
    .delete()
    .eq("user_id", user.id)
    .eq("identity_key", key);
  return { success: !error };
}

export async function deleteTransactions(ids: string[]): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "You must be logged in." };
  }
  if (ids.length === 0) return { success: true };

  const { error } = await supabase.from("transactions").delete().in("id", ids).eq("user_id", user.id);

  if (error) {
    return { success: false, error: error.message };
  }
  return { success: true };
}

export async function updateTransaction(
  id: string,
  updates: {
    description?: string;
    categoryId?: string | null;
    categorySource?: "manual" | "auto" | null;
    reviewedAt?: string | null;
    isRecurring?: boolean;
    bookId?: string | null;
  },
): Promise<{ success: boolean; error?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "You must be logged in." };
  }

  // Recurring is routed through its own helper: flagging a transaction by
  // hand is a confirmation, which needs to create/attach a recurring
  // group, not just flip a column.
  if (updates.isRecurring !== undefined) {
    const res = await setTransactionRecurring(user.id, id, updates.isRecurring);
    if (!res.success) return { success: false, error: "Could not update recurring status." };
  }

  const { error } = await supabase
    .from("transactions")
    .update({
      ...(updates.description !== undefined && { description: updates.description }),
      ...(updates.categoryId !== undefined && { category_id: updates.categoryId }),
      ...(updates.categorySource !== undefined && { category_source: updates.categorySource }),
      ...(updates.reviewedAt !== undefined && { reviewed_at: updates.reviewedAt }),
      ...(updates.bookId !== undefined && { book_id: updates.bookId }),
    })
    .eq("id", id);

  if (error) {
    return { success: false, error: error.message };
  }

  return { success: true };
}

// Bulk equivalent of opening each row's category picker and confirming —
// only clears the "auto, unreviewed" dashed state, never touches the
// category itself.
export async function markTransactionsReviewed(ids: string[]): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || ids.length === 0) return { success: false };

  const { error } = await supabase
    .from("transactions")
    .update({ reviewed_at: new Date().toISOString() })
    .in("id", ids)
    .eq("user_id", user.id);

  return { success: !error };
}

// One-click "Confirm suggestion": the category stays, the row becomes a
// confirmed manual one. Only rows that are still an unreviewed suggestion are
// touched, so the undo below is exact. Never touches rules.
export async function confirmSuggestions(ids: string[]): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || ids.length === 0) return { success: false };

  const now = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase
      .from("transactions")
      .update({ category_source: "manual", reviewed_at: now })
      .in("id", ids.slice(i, i + 200))
      .eq("user_id", user.id)
      .eq("category_source", "auto")
      .is("reviewed_at", null);
    if (error) return { success: false };
  }
  return { success: true };
}

// Undo of confirmSuggestions: back to the dashed, unreviewed suggestion.
export async function unconfirmSuggestions(ids: string[]): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || ids.length === 0) return { success: false };

  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase
      .from("transactions")
      .update({ category_source: "auto", reviewed_at: null })
      .in("id", ids.slice(i, i + 200))
      .eq("user_id", user.id);
    if (error) return { success: false };
  }
  return { success: true };
}

export async function createCategory(
  name: string,
  color: string,
  icon: string,
  kind: CategoryKind = "spending",
  // Books the new category is scoped to; empty = available in every book.
  bookIds: string[] = [],
): Promise<{ id: string; name: string; color: string; icon: string; kind: CategoryKind; bookIds: string[] } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  // New categories append after the current last one rather than defaulting
  // to sort_order 0, which would jump them to the front of the list.
  const { count } = await supabase
    .from("categories")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);

  const { data, error } = await supabase
    .from("categories")
    .insert({ user_id: user.id, name, color, icon, kind, sort_order: count ?? 0 })
    .select("id, name, color, icon, kind")
    .single();

  if (error || !data) return null;

  let savedBookIds: string[] = [];
  if (bookIds.length > 0) {
    const { error: linkError } = await supabase
      .from("category_books")
      .insert(bookIds.map((book_id) => ({ user_id: user.id, category_id: data.id, book_id })));
    if (!linkError) savedBookIds = bookIds;
  }
  return { ...data, bookIds: savedBookIds };
}

// Which books a category is used in. An empty list = every book. Only the
// scope changes: transactions that already have the category keep it.
export async function setCategoryBooks(categoryId: string, bookIds: string[]): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error: deleteError } = await supabase
    .from("category_books")
    .delete()
    .eq("category_id", categoryId)
    .eq("user_id", user.id);
  if (deleteError) return { success: false };
  if (bookIds.length === 0) return { success: true };

  const { error } = await supabase
    .from("category_books")
    .insert(bookIds.map((book_id) => ({ user_id: user.id, category_id: categoryId, book_id })));
  return { success: !error };
}

export async function updateCategory(
  id: string,
  updates: { name?: string; color?: string; icon?: string; kind?: CategoryKind },
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error } = await supabase.from("categories").update(updates).eq("id", id).eq("user_id", user.id);
  return { success: !error };
}

export async function deleteCategory(id: string): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error } = await supabase.from("categories").delete().eq("id", id).eq("user_id", user.id);
  return { success: !error };
}

// `orderedIds` is the full list in its new order — sort_order is just the
// index, so dragging one category re-sends everyone's position.
export async function reorderCategories(orderedIds: string[]): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const results = await Promise.all(
    orderedIds.map((id, index) =>
      supabase.from("categories").update({ sort_order: index }).eq("id", id).eq("user_id", user.id),
    ),
  );

  return { success: results.every((r) => !r.error) };
}

// ---------------------------------------------------------------------------
// Recipient rules — books and categories share the same shape/mechanism:
// a counterparty (IBAN when known, recipient name otherwise) maps to
// exactly one target, always offered as a one-click choice after a manual
// edit, never applied automatically.
// ---------------------------------------------------------------------------

export type RecipientBookRule = { id: string; recipient: string; counterpartyIban: string | null; bookId: string };
export type RecipientCategoryRule = {
  id: string;
  recipient: string;
  counterpartyIban: string | null;
  categoryId: string;
};

export async function getRecipientBookRules(): Promise<RecipientBookRule[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data } = await supabase
    .from("recipient_book_rules")
    .select("id, recipient, counterparty_iban, book_id")
    .eq("user_id", user.id)
    .order("recipient", { ascending: true });

  return (data ?? []).map((r) => ({
    id: r.id,
    recipient: r.recipient,
    counterpartyIban: r.counterparty_iban,
    bookId: r.book_id,
  }));
}

export async function setRecipientBookRule(
  recipient: string,
  bookId: string,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error } = await supabase
    .from("recipient_book_rules")
    .upsert(
      { user_id: user.id, recipient, counterparty_iban: counterpartyIban, book_id: bookId },
      { onConflict: "user_id,identity_key" },
    );
  return { success: !error };
}

export async function deleteRecipientBookRule(
  recipient: string,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const key = identityKey({ recipient, counterpartyIban });
  if (!key) return { success: false };

  const { error } = await supabase
    .from("recipient_book_rules")
    .delete()
    .eq("user_id", user.id)
    .eq("identity_key", key);
  return { success: !error };
}

// Explicit, user-triggered only — never run as a side effect of creating a
// rule. Overwrites book_id on every one of the user's transactions matching
// this counterparty (by IBAN when known, recipient name otherwise).
export async function applyBookRuleToExisting(
  recipient: string,
  bookId: string,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean; count: number }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, count: 0 };

  let query = supabase.from("transactions").update({ book_id: bookId }).eq("user_id", user.id);
  query = counterpartyIban
    ? query.eq("counterparty_iban", normalizeIban(counterpartyIban))
    : query.ilike("recipient", recipient);
  const { data, error } = await query.select("id");

  return { success: !error, count: data?.length ?? 0 };
}

// ---- Books from the Transactions overview --------------------------------
// "Remember for [recipient]" on a book: the rule also fills in the book on
// that recipient's other transactions that have NO book yet. A book chosen
// by hand is never overwritten, and transfers (own-account recipients)
// never get one. Counting and applying share one query so the number shown
// on the toggle is the number applied.
async function unassignedBookIdsForRecipient(
  recipient: string,
  counterpartyIban: string | null,
  excludeId: string | null,
): Promise<{ userId: string; ids: string[] } | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: known } = await supabase
    .from("known_recipients")
    .select("recipient, counterparty_iban, is_own_account")
    .eq("user_id", user.id);
  const ownAccounts = buildOwnAccountSet(
    (known ?? []).map((r) => ({ recipient: r.recipient, counterpartyIban: r.counterparty_iban, isOwnAccount: r.is_own_account })),
  );

  let query = supabase
    .from("transactions")
    .select("id, recipient, counterparty_iban")
    .eq("user_id", user.id)
    .is("book_id", null);
  query = counterpartyIban
    ? query.eq("counterparty_iban", normalizeIban(counterpartyIban))
    : query.ilike("recipient", recipient);
  const { data } = await query;

  const ids = (data ?? [])
    .filter((t) => t.id !== excludeId)
    .filter((t) => !isTransferRecipient({ recipient: t.recipient, counterpartyIban: t.counterparty_iban }, ownAccounts))
    .map((t) => t.id);
  return { userId: user.id, ids };
}

export async function countUnassignedBooksForRecipient(
  recipient: string,
  counterpartyIban: string | null,
  excludeId: string | null,
): Promise<number> {
  return (await unassignedBookIdsForRecipient(recipient, counterpartyIban, excludeId))?.ids.length ?? 0;
}

// Returns the ids it filled in, so the caller can show them and undo.
export async function applyBookToUnassignedForRecipient(
  recipient: string,
  counterpartyIban: string | null,
  bookId: string,
  excludeId: string | null,
): Promise<{ success: boolean; ids: string[] }> {
  const found = await unassignedBookIdsForRecipient(recipient, counterpartyIban, excludeId);
  if (!found) return { success: false, ids: [] };
  if (found.ids.length === 0) return { success: true, ids: [] };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("transactions")
    .update({ book_id: bookId })
    .in("id", found.ids)
    .eq("user_id", found.userId)
    .is("book_id", null)
    .select("id");
  return { success: !error, ids: (data ?? []).map((r) => r.id) };
}

// Bulk "Set book" and every undo of a book change: sets one book (or none)
// on the given transactions.
export async function setTransactionsBook(ids: string[], bookId: string | null): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || ids.length === 0) return { success: false };
  const { error } = await supabase.from("transactions").update({ book_id: bookId }).in("id", ids).eq("user_id", user.id);
  return { success: !error };
}

export async function countTransactionsForRecipient(
  recipient: string,
  counterpartyIban: string | null = null,
): Promise<number> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return 0;

  let query = supabase
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);
  query = counterpartyIban
    ? query.eq("counterparty_iban", normalizeIban(counterpartyIban))
    : query.ilike("recipient", recipient);
  const { count } = await query;

  return count ?? 0;
}

export async function getRecipientCategoryRules(): Promise<RecipientCategoryRule[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data } = await supabase
    .from("recipient_category_rules")
    .select("id, recipient, counterparty_iban, category_id")
    .eq("user_id", user.id)
    .order("recipient", { ascending: true });

  return (data ?? []).map((r) => ({
    id: r.id,
    recipient: r.recipient,
    counterpartyIban: r.counterparty_iban,
    categoryId: r.category_id,
  }));
}

export async function setRecipientCategoryRule(
  recipient: string,
  categoryId: string,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const { error } = await supabase
    .from("recipient_category_rules")
    .upsert(
      { user_id: user.id, recipient, counterparty_iban: counterpartyIban, category_id: categoryId },
      { onConflict: "user_id,identity_key" },
    );
  return { success: !error };
}

export async function deleteRecipientCategoryRule(
  recipient: string,
  counterpartyIban: string | null = null,
): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false };

  const key = identityKey({ recipient, counterpartyIban });
  if (!key) return { success: false };

  const { error } = await supabase
    .from("recipient_category_rules")
    .delete()
    .eq("user_id", user.id)
    .eq("identity_key", key);
  return { success: !error };
}

// Backs the recipient field of Settings → Rules' manual "+ Add rule" form —
// a plain <datalist> of recipients the user has actually transacted with,
// so picking one is possible without requiring it (a rule for a recipient
// with no transactions yet, e.g. ahead of a future import, is still valid).
export async function getDistinctRecipients(): Promise<string[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data } = await supabase
    .from("transactions")
    .select("recipient")
    .eq("user_id", user.id)
    .not("recipient", "is", null);

  return Array.from(new Set((data ?? []).map((r) => r.recipient as string))).sort((a, b) =>
    a.localeCompare(b),
  );
}

// ---------------------------------------------------------------------------
// Unified rules — "known recipients" (transfer flags), recipient->book, and
// recipient->category rules are presented as one list in Settings; the
// underlying tables stay separate since they're shaped differently and
// queried from different places (import checks, resolution chains).
// ---------------------------------------------------------------------------

export type UnifiedRule = {
  id: string;
  recipient: string;
  counterpartyIban: string | null;
  kind: "transfer" | "book" | "category";
  targetId: string | null; // book id or category id; null for transfer rules
};

export async function getAllRules(): Promise<UnifiedRule[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const [{ data: transfers }, { data: bookRules }, { data: categoryRules }] = await Promise.all([
    supabase
      .from("known_recipients")
      .select("id, recipient, counterparty_iban")
      .eq("user_id", user.id)
      .eq("is_own_account", true),
    supabase.from("recipient_book_rules").select("id, recipient, counterparty_iban, book_id").eq("user_id", user.id),
    supabase
      .from("recipient_category_rules")
      .select("id, recipient, counterparty_iban, category_id")
      .eq("user_id", user.id),
  ]);

  const rules: UnifiedRule[] = [
    ...(transfers ?? []).map((r) => ({
      id: r.id,
      recipient: r.recipient,
      counterpartyIban: r.counterparty_iban,
      kind: "transfer" as const,
      targetId: null,
    })),
    ...(bookRules ?? []).map((r) => ({
      id: r.id,
      recipient: r.recipient,
      counterpartyIban: r.counterparty_iban,
      kind: "book" as const,
      targetId: r.book_id,
    })),
    ...(categoryRules ?? []).map((r) => ({
      id: r.id,
      recipient: r.recipient,
      counterpartyIban: r.counterparty_iban,
      kind: "category" as const,
      targetId: r.category_id,
    })),
  ];

  return rules.sort((a, b) => a.recipient.localeCompare(b.recipient));
}

// ---------------------------------------------------------------------------
// Duplicate cleanup — exact-match duplicates within an account left over
// from before row-level import dedup existed. Matches on identity fields
// only (counterparty + amount + date[+time]) — never category, note,
// reviewed state, or book, since those are applied after import and a
// transaction categorised since the original import must still be
// recognized as a duplicate of a freshly re-imported copy.
// ---------------------------------------------------------------------------

export type DuplicateTransaction = {
  id: string;
  createdAt: string;
  occurredAt: string;
  hasPreciseTime: boolean;
  recipient: string | null;
  amount: number;
  description: string | null;
  rawDescription: string | null;
  // Set once the user has decided about this row's group; see
  // confirmDuplicateReview.
  reviewedAt: string | null;
};

export type DuplicateGroup = {
  key: string;
  accountId: string;
  matchedOn: "date-time" | "date-only";
  // Why these rows were grouped, in one sentence.
  reason: string;
  transactions: DuplicateTransaction[];
};

export async function getDuplicateGroups(): Promise<DuplicateGroup[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  // PostgREST caps one response at 1000 rows; without paging, duplicates
  // among the rest of a larger history would never be found.
  const data: {
    id: string;
    account_id: string;
    occurred_at: string;
    has_precise_time: boolean;
    amount: number;
    recipient: string | null;
    counterparty_iban: string | null;
    description: string | null;
    raw_description: string | null;
    created_at: string;
    duplicate_reviewed_at?: string | null;
  }[] = [];
  const PAGE = 1000;
  const BASE_COLUMNS =
    "id, account_id, occurred_at, has_precise_time, amount, recipient, counterparty_iban, description, raw_description, created_at";
  // duplicate_reviewed_at comes from a newer migration; until it's applied
  // the panel still works, it just can't remember reviewed groups.
  let withReviewed = true;
  for (let from = 0; ; from += PAGE) {
    const { data: page, error } = await supabase
      .from("transactions")
      .select(withReviewed ? `${BASE_COLUMNS}, duplicate_reviewed_at` : BASE_COLUMNS)
      .eq("user_id", user.id)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      if (withReviewed && (error.code === "42703" || error.code === "PGRST204")) {
        console.warn("[duplicates] duplicate_reviewed_at column missing — reviewed groups can't be remembered");
        withReviewed = false;
        data.length = 0;
        from = -PAGE;
        continue;
      }
      console.error("[duplicates] could not read transactions:", error);
      return [];
    }
    data.push(...(page as unknown as typeof data));
    if (page.length < PAGE) break;
  }

  const groups = new Map<string, DuplicateGroup>();
  for (const tx of data) {
    const matchedOn: "date-time" | "date-only" = tx.has_precise_time ? "date-time" : "date-only";
    const key = [
      tx.account_id,
      transactionMatchKey({
        occurredAt: tx.occurred_at,
        hasPreciseTime: tx.has_precise_time,
        amount: tx.amount,
        recipient: tx.recipient,
        counterpartyIban: tx.counterparty_iban,
      }),
    ].join("|");

    const entry: DuplicateTransaction = {
      id: tx.id,
      createdAt: tx.created_at,
      occurredAt: tx.occurred_at,
      hasPreciseTime: tx.has_precise_time,
      recipient: tx.recipient,
      amount: tx.amount,
      description: tx.description,
      rawDescription: tx.raw_description,
      reviewedAt: tx.duplicate_reviewed_at ?? null,
    };

    const existing = groups.get(key);
    if (existing) {
      existing.transactions.push(entry);
    } else {
      groups.set(key, { key, accountId: tx.account_id, matchedOn, reason: "", transactions: [entry] });
    }
  }

  // Rows that match on date/amount/recipient but whose descriptions carry
  // different times, references or account numbers aren't duplicates: split
  // each group into clusters that don't contradict each other.
  const clustered: DuplicateGroup[] = [];
  for (const g of groups.values()) {
    if (g.transactions.length < 2) continue;
    const ordered = [...g.transactions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const clusters = clusterByIdentifiers(ordered);
    clusters.forEach((cluster, i) => {
      if (cluster.length < 2) return;
      clustered.push({
        ...g,
        key: clusters.length === 1 ? g.key : `${g.key}#${i}`,
        transactions: cluster,
        reason: explainMatch(cluster, g.matchedOn),
      });
    });
  }

  // A group stays hidden once every row in it has been reviewed; a new
  // matching row (not yet reviewed) brings it back.
  return clustered.filter((g) => g.transactions.some((t) => !t.reviewedAt));
}

export type DuplicateDecision = { keepIds: string[]; deleteIds: string[] };

// Applies the review panel's decisions in one go. Every group must keep at
// least one row; rows to delete are removed, and the rows kept are stamped
// as reviewed so the group isn't offered again.
export async function confirmDuplicateReview(
  decisions: DuplicateDecision[],
): Promise<{ success: true; deleted: number; reviewed: number } | { success: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "You must be logged in." };

  if (decisions.some((d) => d.keepIds.length === 0)) {
    return { success: false, error: "Every group must keep at least one transaction." };
  }

  const deleteIds = decisions.flatMap((d) => d.deleteIds);
  const keepIds = decisions.flatMap((d) => d.keepIds);

  // Mark first: if the delete then fails, nothing was lost and the kept rows
  // are merely marked as reviewed.
  let reviewedSaved = true;
  if (keepIds.length > 0) {
    const { error } = await supabase
      .from("transactions")
      .update({ duplicate_reviewed_at: new Date().toISOString() })
      .in("id", keepIds)
      .eq("user_id", user.id);
    if (error) {
      const columnMissing = error.code === "42703" || error.code === "PGRST204";
      // Before the migration is applied, deleting copies must still work;
      // only a pure "keep all" has nothing else to do and has to fail.
      if (!columnMissing || deleteIds.length === 0) {
        console.error("[duplicates] could not mark as reviewed:", error);
        return {
          success: false,
          error: columnMissing
            ? "Reviewed groups can't be saved yet: the database migration 20261207140000_add_duplicate_reviewed_at.sql hasn't been applied."
            : `Could not save the review: ${error.message}`,
        };
      }
      console.warn("[duplicates] duplicate_reviewed_at column missing — deleting only");
      reviewedSaved = false;
    }
  }

  if (deleteIds.length > 0) {
    const { error } = await supabase.from("transactions").delete().in("id", deleteIds).eq("user_id", user.id);
    if (error) {
      console.error("[duplicates] could not delete:", error);
      return { success: false, error: `Could not delete: ${error.message}` };
    }
  }

  return { success: true, deleted: deleteIds.length, reviewed: reviewedSaved ? keepIds.length : 0 };
}

export { normalizeRecipient };
