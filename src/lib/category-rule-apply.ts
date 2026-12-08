import { identityKey } from "@/lib/counterparty-identity";
import { buildOwnAccountSet, isTransferRecipient, type KnownRecipient } from "@/lib/known-recipients";

// Applying recipient category rules to transactions that already exist.
// Pure so the count shown before applying and what is actually written
// always come from the same decision.
//
// Matching is the same as at import (lib/book-resolution): a transaction's
// identity is its counterparty IBAN when it has one, otherwise its recipient
// name, and a rule matches when its own identity is equal. Rule identities
// are unique per user, so a transaction can match at most one rule; an IBAN
// rule therefore always wins over a name-only rule for a transaction that
// has that IBAN. `ambiguous` exists for safety and stays 0 under this model.

export type RuleTx = {
  id: string;
  recipient: string | null;
  counterpartyIban: string | null;
  categoryId: string | null;
  categorySource: "manual" | "auto" | null;
  reviewedAt: string | null;
  hasSplits: boolean;
};

export type CategoryRule = { recipient: string; counterpartyIban: string | null; categoryId: string };

export type PlannedChange = {
  id: string;
  categoryId: string;
  previous: { categoryId: string | null; categorySource: "manual" | "auto" | null; reviewedAt: string | null };
};

export type RulePlan = { changes: PlannedChange[]; recipients: number; ambiguous: number };

// A transaction a rule may (re)categorise: no category yet, or an automatic
// one that hasn't been confirmed. Never a manual or confirmed category, never
// a split transaction (its lines carry the categories), never a transfer.
export function isRuleEligible(tx: RuleTx): boolean {
  if (tx.hasSplits) return false;
  if (tx.categoryId === null) return true;
  return tx.categorySource === "auto" && tx.reviewedAt === null;
}

export function planCategoryRules(
  txs: RuleTx[],
  rules: CategoryRule[],
  known: KnownRecipient[],
  excludeIds: Set<string> = new Set(),
  // The re-apply action leaves rows that already have the rule's category
  // alone. The "Remember for" toggle keeps them in: its count is taken before
  // a category is chosen, so counting and applying only agree if both treat
  // those rows the same way (rewriting auto -> the same auto is harmless).
  skipUnchanged = true,
): RulePlan {
  const byKey = new Map<string, string[]>();
  for (const r of rules) {
    const key = identityKey({ recipient: r.recipient, counterpartyIban: r.counterpartyIban });
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), r.categoryId]);
  }
  const ownAccounts = buildOwnAccountSet(known);

  const changes: PlannedChange[] = [];
  const recipients = new Set<string>();
  let ambiguous = 0;
  for (const tx of txs) {
    if (excludeIds.has(tx.id) || !isRuleEligible(tx)) continue;
    if (isTransferRecipient({ recipient: tx.recipient, counterpartyIban: tx.counterpartyIban }, ownAccounts)) continue;
    const key = identityKey({ recipient: tx.recipient, counterpartyIban: tx.counterpartyIban });
    if (!key) continue;
    const matches = Array.from(new Set(byKey.get(key) ?? []));
    if (matches.length === 0) continue;
    if (matches.length > 1) {
      ambiguous++;
      continue;
    }
    if (skipUnchanged && tx.categoryId === matches[0]) continue;
    changes.push({
      id: tx.id,
      categoryId: matches[0],
      previous: { categoryId: tx.categoryId, categorySource: tx.categorySource, reviewedAt: tx.reviewedAt },
    });
    recipients.add(key);
  }
  return { changes, recipients: recipients.size, ambiguous };
}
