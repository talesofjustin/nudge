// Recipient names are ambiguous (two different "J. de Vries"), bank
// account numbers aren't. Every place that needs to recognize "the same
// counterparty again" — rules, transfer detection, duplicate matching,
// recurring grouping — should use this single precedence: IBAN when both
// sides have one, the recipient name otherwise. Mirrors the identity_key
// generated column on the rule tables so app-layer lookups and DB
// constraints agree on what "the same counterparty" means.
export type Counterparty = { recipient: string | null; counterpartyIban?: string | null };

export function normalizeRecipient(recipient: string): string {
  return recipient.trim().toLowerCase();
}

export function normalizeIban(iban: string): string {
  return iban.replace(/\s+/g, "").toUpperCase();
}

// Null when there's neither an IBAN nor a recipient to key on (nothing to
// identify this counterparty by at all).
export function identityKey(counterparty: Counterparty): string | null {
  if (counterparty.counterpartyIban) return normalizeIban(counterparty.counterpartyIban);
  if (counterparty.recipient) return normalizeRecipient(counterparty.recipient);
  return null;
}

// The ONLY fields that make two transactions "the same transaction" for
// duplicate-detection purposes, both on import and in the cleanup tool.
// Deliberately excludes everything a user or the app applies after the
// fact — category, category_source, reviewed_at, book, note/description —
// since a transaction categorised (or re-noted) after import must still be
// recognized as a duplicate when the same statement is re-imported. Using
// description as a tiebreaker was the actual cause of a real bug: editing
// a note between imports silently broke re-import dedup for that row.
export function transactionMatchKey(tx: {
  occurredAt: string;
  hasPreciseTime: boolean;
  amount: number;
  recipient: string | null;
  counterpartyIban?: string | null;
}): string {
  const counterparty = identityKey({ recipient: tx.recipient, counterpartyIban: tx.counterpartyIban }) ?? "";
  return `${matchDateComponent(tx.occurredAt, tx.hasPreciseTime)}|${matchAmountComponent(tx.amount)}|${counterparty}`;
}

// A file row carries "2026-11-24T14:03:00.000Z" while the same instant read
// back from Postgres is "2026-11-24T14:03:00+00:00" — comparing the raw
// strings would never match, so precise timestamps are normalized first.
function matchDateComponent(occurredAt: string, hasPreciseTime: boolean): string {
  if (!hasPreciseTime) return occurredAt.slice(0, 10);
  // Plain string handling (both sides are UTC), not the JS Date parser.
  const m = occurredAt.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : occurredAt;
}

// The sign is part of the identity on purpose: a +2000 and a -2000 on the
// same day with the same counterparty are two different transactions (a
// payment and its refund), never duplicates of each other.
function matchAmountComponent(amount: number): string {
  return amount.toFixed(2);
}
