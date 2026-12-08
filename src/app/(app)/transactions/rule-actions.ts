"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import {
  planCategoryRules,
  type CategoryRule,
  type PlannedChange,
  type RuleTx,
} from "@/lib/category-rule-apply";
import { identityKey, normalizeIban } from "@/lib/counterparty-identity";
import type { KnownRecipient } from "@/lib/known-recipients";

// Applying category rules to transactions that already exist. Counting and
// applying run the same plan (lib/category-rule-apply), so the number the
// user sees before is the number written after.

const PAGE = 1000;

export type RuleScope = { bookId: string | null; accountId: string | null };

export type AppliedChange = PlannedChange;

async function loadUserId(supabase: SupabaseClient): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

// Every row a rule may touch (no category, or an unconfirmed automatic one),
// paged because Supabase returns at most 1000 rows per request.
async function loadCandidates(supabase: SupabaseClient, userId: string, scope: RuleScope): Promise<RuleTx[]> {
  const splitIds = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data } = await supabase
      .from("transaction_splits")
      .select("transaction_id")
      .eq("user_id", userId)
      .range(from, from + PAGE - 1);
    for (const r of data ?? []) splitIds.add(r.transaction_id as string);
    if (!data || data.length < PAGE) break;
  }

  const out: RuleTx[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from("transactions")
      .select("id, recipient, counterparty_iban, category_id, category_source, reviewed_at")
      .eq("user_id", userId)
      .or("category_id.is.null,and(category_source.eq.auto,reviewed_at.is.null)")
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (scope.bookId) q = q.eq("book_id", scope.bookId);
    if (scope.accountId) q = q.eq("account_id", scope.accountId);
    const { data } = await q;
    for (const t of data ?? []) {
      out.push({
        id: t.id as string,
        recipient: (t.recipient as string | null) ?? null,
        counterpartyIban: (t.counterparty_iban as string | null) ?? null,
        categoryId: (t.category_id as string | null) ?? null,
        categorySource: (t.category_source as "manual" | "auto" | null) ?? null,
        reviewedAt: (t.reviewed_at as string | null) ?? null,
        hasSplits: splitIds.has(t.id as string),
      });
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

async function loadKnown(supabase: SupabaseClient, userId: string): Promise<KnownRecipient[]> {
  const { data } = await supabase
    .from("known_recipients")
    .select("recipient, counterparty_iban, is_own_account")
    .eq("user_id", userId);
  return (data ?? []).map((r) => ({
    recipient: r.recipient as string,
    counterpartyIban: (r.counterparty_iban as string | null) ?? null,
    isOwnAccount: r.is_own_account as boolean,
  }));
}

async function loadRules(supabase: SupabaseClient, userId: string): Promise<CategoryRule[]> {
  const { data } = await supabase
    .from("recipient_category_rules")
    .select("recipient, counterparty_iban, category_id")
    .eq("user_id", userId);
  return (data ?? []).map((r) => ({
    recipient: r.recipient as string,
    counterpartyIban: (r.counterparty_iban as string | null) ?? null,
    categoryId: r.category_id as string,
  }));
}

// The candidates that belong to one counterparty, by the same identity the
// import and the rules use.
function ofRecipient(txs: RuleTx[], recipient: string, iban: string | null): RuleTx[] {
  const key = identityKey({ recipient, counterpartyIban: iban ? normalizeIban(iban) : null });
  return txs.filter((t) => identityKey({ recipient: t.recipient, counterpartyIban: t.counterpartyIban }) === key);
}

// How many OTHER transactions "Remember for [recipient]" will also fill in.
export async function countRuleTargets(
  recipient: string,
  counterpartyIban: string | null,
  excludeId: string | null,
): Promise<number> {
  const supabase = await createClient();
  const userId = await loadUserId(supabase);
  if (!userId) return 0;
  const [txs, known] = await Promise.all([loadCandidates(supabase, userId, { bookId: null, accountId: null }), loadKnown(supabase, userId)]);
  const plan = planCategoryRules(
    ofRecipient(txs, recipient, counterpartyIban),
    [{ recipient, counterpartyIban, categoryId: "__pending__" }],
    known,
    new Set(excludeId ? [excludeId] : []),
    false,
  );
  return plan.changes.length;
}

async function writeChanges(
  supabase: SupabaseClient,
  userId: string,
  changes: PlannedChange[],
): Promise<PlannedChange[]> {
  const written: PlannedChange[] = [];
  const byCategory = new Map<string, PlannedChange[]>();
  for (const c of changes) byCategory.set(c.categoryId, [...(byCategory.get(c.categoryId) ?? []), c]);
  for (const [categoryId, list] of byCategory) {
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      const { data, error } = await supabase
        .from("transactions")
        .update({ category_id: categoryId, category_source: "auto", reviewed_at: null })
        .in("id", chunk.map((c) => c.id))
        .eq("user_id", userId)
        .select("id");
      if (error) continue;
      const ok = new Set((data ?? []).map((r) => r.id as string));
      written.push(...chunk.filter((c) => ok.has(c.id)));
    }
  }
  return written;
}

// Saves nothing about the rule itself (the caller did): applies a rule to the
// recipient's other eligible transactions. Rows become automatic and
// unreviewed, so they show the dashed badge to be confirmed.
export async function applyRuleForRecipient(
  recipient: string,
  counterpartyIban: string | null,
  categoryId: string,
  excludeId: string | null,
): Promise<{ success: boolean; changes: AppliedChange[] }> {
  const supabase = await createClient();
  const userId = await loadUserId(supabase);
  if (!userId) return { success: false, changes: [] };
  const [txs, known] = await Promise.all([loadCandidates(supabase, userId, { bookId: null, accountId: null }), loadKnown(supabase, userId)]);
  const plan = planCategoryRules(
    ofRecipient(txs, recipient, counterpartyIban),
    [{ recipient, counterpartyIban, categoryId }],
    known,
    new Set(excludeId ? [excludeId] : []),
    false,
  );
  const written = await writeChanges(supabase, userId, plan.changes);
  return { success: written.length === plan.changes.length, changes: written };
}

export type RulePreview = { count: number; recipients: number; ambiguous: number };

// "Apply rules to uncategorised transactions": preview first, then apply.
export async function previewApplyRules(scope: RuleScope): Promise<RulePreview> {
  const supabase = await createClient();
  const userId = await loadUserId(supabase);
  if (!userId) return { count: 0, recipients: 0, ambiguous: 0 };
  const [txs, rules, known] = await Promise.all([
    loadCandidates(supabase, userId, scope),
    loadRules(supabase, userId),
    loadKnown(supabase, userId),
  ]);
  const plan = planCategoryRules(txs, rules, known);
  return { count: plan.changes.length, recipients: plan.recipients, ambiguous: plan.ambiguous };
}

export async function applyAllRules(
  scope: RuleScope,
): Promise<{ success: boolean; changes: AppliedChange[]; recipients: number; ambiguous: number }> {
  const supabase = await createClient();
  const userId = await loadUserId(supabase);
  if (!userId) return { success: false, changes: [], recipients: 0, ambiguous: 0 };
  const [txs, rules, known] = await Promise.all([
    loadCandidates(supabase, userId, scope),
    loadRules(supabase, userId),
    loadKnown(supabase, userId),
  ]);
  const plan = planCategoryRules(txs, rules, known);
  const written = await writeChanges(supabase, userId, plan.changes);
  return {
    success: written.length === plan.changes.length,
    changes: written,
    recipients: plan.recipients,
    ambiguous: plan.ambiguous,
  };
}

// Undo: puts each row back exactly as it was (category, source, reviewed).
export async function restoreCategoryChanges(changes: AppliedChange[]): Promise<{ success: boolean }> {
  const supabase = await createClient();
  const userId = await loadUserId(supabase);
  if (!userId || changes.length === 0) return { success: false };
  const groups = new Map<string, PlannedChange[]>();
  for (const c of changes) {
    const k = JSON.stringify(c.previous);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  let ok = true;
  for (const list of groups.values()) {
    const prev = list[0].previous;
    for (let i = 0; i < list.length; i += 200) {
      const { error } = await supabase
        .from("transactions")
        .update({ category_id: prev.categoryId, category_source: prev.categorySource, reviewed_at: prev.reviewedAt })
        .in("id", list.slice(i, i + 200).map((c) => c.id))
        .eq("user_id", userId);
      if (error) ok = false;
    }
  }
  return { success: ok };
}
