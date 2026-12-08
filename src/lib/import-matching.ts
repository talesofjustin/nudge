import { transactionMatchKey } from "@/lib/counterparty-identity";
import { cleanRecipientName } from "@/lib/import-parsing/recipient";

export type ImportRow = {
  date: string;
  amount: number;
  recipient: string | null;
  // Set when `recipient` was cleaned from the text the statement printed:
  // the original, kept in the note and used so older rules still match.
  originalRecipient?: string | null;
  description: string | null;
  counterpartyIban: string | null;
  hasPreciseTime: boolean;
  recurringReference: string | null;
  // The bank's own reference for the transaction, when the file has one.
  // Not unique on its own (a fee row can share its parent's reference), so
  // it only ever refines the date/amount/counterparty match below.
  bankReference: string | null;
  // The text stored as raw_description when it differs from `description`
  // (statement PDFs keep booking date, foreign amount and rate there).
  rawDescription?: string | null;
  // True when `bankReference` is a composite identity (statement PDFs have
  // no bank id): rows then match ONLY on an exactly equal reference, never
  // on the looser date/amount/counterparty fallback.
  referenceIsIdentity?: boolean;
  // Which uploaded file the row came from (multi-file imports).
  source?: string;
};

// What the review step hands the server: every parsed, valid row of the
// file — not just the ticked ones — so the server can count identical rows
// against the database over the whole file rather than over a subset.
export type ImportSubmitRow = ImportRow & {
  selected: boolean;
  // The user ticked a row the review step had flagged "already imported".
  overrideDuplicate: boolean;
};

// A row that could not be turned into a transaction, kept with the reason
// so the review step can show it instead of losing it.
export type RejectedRow = {
  rowNumber: number;
  reason: string;
  date: string;
  amount: string;
  recipient: string;
  source?: string;
};

export type ExistingEntry = {
  occurredAt: string;
  hasPreciseTime: boolean;
  amount: number;
  recipient: string | null;
  counterpartyIban: string | null;
  bankReference: string | null;
};

function key(row: {
  date?: string;
  occurredAt?: string;
  hasPreciseTime: boolean;
  amount: number;
  recipient: string | null;
  counterpartyIban: string | null;
}): string {
  return transactionMatchKey({
    occurredAt: (row.date ?? row.occurredAt)!,
    hasPreciseTime: row.hasPreciseTime,
    amount: row.amount,
    // Both sides are compared by their clean name, so a row stored before
    // names were cleaned, one stored after, and the same line in a new file
    // all match each other.
    recipient: row.recipient === null ? null : cleanRecipientName(row.recipient),
    counterpartyIban: row.counterpartyIban,
  });
}

// Which file rows are already in the database, by COUNT: identical rows on
// the same day are legitimate (three equal charges), so a file with 3 equal
// rows against 2 stored ones yields 2 duplicates and 1 new row — never all
// 3 flagged, and never 3 imported on top of 2.
//
// Two passes so a bank reference is honoured when both sides have one:
// first each file row claims a stored row with the same match key AND the
// same reference; then rows still unmatched claim any remaining stored row
// with the same match key (older rows have no reference, and a reference
// that changed between exports must not produce a duplicate). Results are
// in input order.
export function markDuplicates(rows: ImportRow[], existing: ExistingEntry[]): boolean[] {
  const pool = new Map<string, (string | null)[]>();
  for (const entry of existing) {
    const k = key(entry);
    const list = pool.get(k);
    if (list) list.push(entry.bankReference);
    else pool.set(k, [entry.bankReference]);
  }

  const isDuplicate = rows.map(() => false);

  rows.forEach((row, i) => {
    if (!row.bankReference) return;
    const list = pool.get(key(row));
    const at = list ? list.indexOf(row.bankReference) : -1;
    if (list && at !== -1) {
      list.splice(at, 1);
      isDuplicate[i] = true;
    }
  });

  rows.forEach((row, i) => {
    if (isDuplicate[i] || row.referenceIsIdentity) return;
    const list = pool.get(key(row));
    if (list && list.length > 0) {
      list.shift();
      isDuplicate[i] = true;
    }
  });

  return isDuplicate;
}

export type ImportTally = {
  total: number;
  newCount: number;
  alreadyImportedCount: number;
  rejectedCount: number;
  // Always true unless something dropped a row on the way; the review step
  // shows an error when it isn't.
  balanced: boolean;
};

// Every parsed row ends in exactly one state: new, already imported, or
// rejected. `parsedTotal` is what the file parser produced, independent of
// the three buckets, so a row lost anywhere in between shows up as an
// imbalance rather than going unnoticed.
export function tallyRows(parsedTotal: number, isDuplicate: boolean[], rejectedCount: number): ImportTally {
  const alreadyImportedCount = isDuplicate.filter(Boolean).length;
  const newCount = isDuplicate.length - alreadyImportedCount;
  return {
    total: parsedTotal,
    newCount,
    alreadyImportedCount,
    rejectedCount,
    balanced: newCount + alreadyImportedCount + rejectedCount === parsedTotal,
  };
}
