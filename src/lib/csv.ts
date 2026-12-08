import { extractCounterpartyIban, extractTransactionTime, extractRecurringReference } from "@/lib/parse-raw-description";
import {
  applySign,
  describeDateFormat,
  detectAmountColumn,
  normalizeHeader,
  parseAmountCell,
  parseDateCell,
  resolveHeader,
  type ParseSettings,
} from "@/lib/import-parsing";
import { normalizeIban } from "@/lib/counterparty-identity";
import type { ImportRow, RejectedRow } from "@/lib/import-matching";

export type ParsedRow = Record<string, string>;

export type ColumnMapping = {
  date: string | null;
  amount: string | null;
  recipient: string | null;
  description: string | null;
  // Optional debit/credit indicator column (e.g. ING's "Af Bij", or a
  // generic "Debit/Credit" column). When set, its value overrides whatever
  // sign the amount column itself has.
  sign: string | null;
  // Optional dedicated counterparty-account column (e.g. ING's
  // "Tegenrekening"). When absent, it's parsed from the description's
  // embedded "IBAN:" field instead — see lib/parse-raw-description.ts.
  counterpartyIban: string | null;
  // Optional bank reference column (e.g. Knab's "Referentie"). Used to tell
  // apart otherwise identical transactions when re-importing.
  reference: string | null;
};

const DATE_HINTS = ["transactiedatum", "date", "datum", "posted", "transaction date"];
const AMOUNT_HINTS = ["amount", "bedrag", "value", "debit", "credit", "total"];
const RECIPIENT_HINTS = ["payee", "recipient", "merchant", "tegenrekeninghouder", "naam", "name"];
const DESCRIPTION_HINTS = ["description", "mededeling", "memo", "note", "details", "omschrijving"];
const SIGN_HINTS = [
  "af bij",
  "af/bij",
  "debit/credit",
  "credit/debit",
  "creditdebet",
  "debetcredit",
  "credit/debet",
  "debet/credit",
  "dr/cr",
  "cr/dr",
  "type",
];
const COUNTERPARTY_IBAN_HINTS = ["tegenrekeningnummer", "tegenrekening", "counterparty", "counter party", "iban"];
const REFERENCE_HINTS = ["referentie", "reference", "transaction id", "transactie id"];

function guessColumn(headers: string[], hints: string[]): string | null {
  // Trailing spaces, capitals and accents in a header never stop a match.
  const lower = headers.map(normalizeHeader);
  for (const hint of hints) {
    const idx = lower.findIndex((h) => h.includes(hint));
    if (idx !== -1) return headers[idx];
  }
  return null;
}

// With the file's rows the amount column is found from its content (a
// column whose values read as numbers), the header only deciding between
// candidates; without rows only header names can be used.
export function guessColumnMappingWithNotes(
  headers: string[],
  rows?: ParsedRow[],
): { mapping: ColumnMapping; notes: string[] } {
  const mapping: ColumnMapping = {
    date: guessColumn(headers, DATE_HINTS),
    amount: guessColumn(headers, AMOUNT_HINTS),
    recipient: guessColumn(headers, RECIPIENT_HINTS),
    description: guessColumn(headers, DESCRIPTION_HINTS),
    sign: guessColumn(headers, SIGN_HINTS),
    counterpartyIban: guessColumn(headers, COUNTERPARTY_IBAN_HINTS),
    reference: guessColumn(headers, REFERENCE_HINTS),
  };
  const notes: string[] = [];
  if (rows) {
    const found = detectAmountColumn(headers, rows, [mapping.date, mapping.reference, mapping.sign, mapping.counterpartyIban]);
    mapping.amount = found?.column ?? null;
    if (found?.note) notes.push(found.note);
  }
  return { mapping, notes };
}

export const MAPPING_COLUMN_KEYS = [
  "date",
  "amount",
  "recipient",
  "description",
  "sign",
  "counterpartyIban",
  "reference",
] as const satisfies readonly (keyof ColumnMapping)[];

// A saved mapping refers to header names as they were when it was saved. Each
// is matched to this file's header (forgiving trailing spaces, case, accents);
// `missing` lists saved names the file doesn't have at all.
export function resolveSavedMapping(
  saved: Partial<ColumnMapping>,
  headers: string[],
): { mapping: Partial<ColumnMapping>; missing: string[] } {
  const mapping: Partial<ColumnMapping> = {};
  const missing: string[] = [];
  for (const key of MAPPING_COLUMN_KEYS) {
    const name = saved[key];
    if (name === undefined) continue;
    if (name === null) {
      mapping[key] = null;
      continue;
    }
    const found = resolveHeader(name, headers);
    if (found) mapping[key] = found;
    else missing.push(name);
  }
  return { mapping, missing };
}

export function guessColumnMapping(headers: string[], rows?: ParsedRow[]): ColumnMapping {
  return guessColumnMappingWithNotes(headers, rows).mapping;
}

function cleanField(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export type MappedRow = {
  raw: ParsedRow;
  date: string | null;
  amount: number | null;
  recipient: string | null;
  description: string | null;
  counterpartyIban: string | null;
  hasPreciseTime: boolean;
  recurringReference: string | null;
  reference: string | null;
  valid: boolean;
  // Why the row can't be imported (null when valid). Always set for an
  // invalid row so a rejected row is never unexplained.
  rejectReason: string | null;
};

// Cell text -> date/amount/sign is entirely lib/import-parsing's job; this
// only decides which column feeds which parser and records why a row failed.
export function mapRows(rows: ParsedRow[], mapping: ColumnMapping, settings: ParseSettings): MappedRow[] {
  return rows.map((raw) => {
    const reasons: string[] = [];

    let date: string | null = null;
    let hasPreciseTime = false;
    if (!mapping.date) reasons.push("no date column is mapped");
    else if (!settings.dateFormat) reasons.push("no date format is chosen");
    else {
      const parsed = parseDateCell(raw[mapping.date], settings.dateFormat);
      const rawDate = raw[mapping.date]?.trim();
      if (parsed.ok) {
        date = parsed.iso;
        hasPreciseTime = parsed.time !== null;
      } else if (parsed.reason === "empty") reasons.push("date is empty");
      else if (parsed.reason === "calendar") reasons.push(`date "${rawDate}" isn't a real calendar date`);
      else reasons.push(`date "${rawDate}" doesn't match the format ${describeDateFormat(settings.dateFormat)}`);
    }

    let amount: number | null = null;
    if (!mapping.amount) reasons.push("no amount column is mapped");
    else if (!settings.amountFormat) reasons.push("no amount format is chosen");
    else {
      const parsed = parseAmountCell(raw[mapping.amount], settings.amountFormat);
      if (parsed.ok) {
        const signed = applySign(
          parsed.value,
          mapping.sign ? raw[mapping.sign] : undefined,
          mapping.sign ? settings.expenseValue : null,
          settings.invertSign,
        );
        if (signed.ok) amount = signed.amount;
        else reasons.push(signed.reason);
      } else if (parsed.reason === "empty") reasons.push("amount is empty");
      else reasons.push(`amount "${raw[mapping.amount]?.trim()}" doesn't match the chosen number format`);
    }

    const recipient = mapping.recipient ? cleanField(raw[mapping.recipient]) : null;
    const description = mapping.description ? cleanField(raw[mapping.description]) : null;

    // Normalized once at the point of entry (no spaces, uppercase) so every
    // downstream table that stores counterparty_iban — transactions, rule
    // tables — agrees on the exact same string, matching the DB-generated
    // identity_key columns that key off it directly.
    const mappedIban = mapping.counterpartyIban ? cleanField(raw[mapping.counterpartyIban]) : null;
    const rawIban = mappedIban ?? extractCounterpartyIban(description);
    const counterpartyIban = rawIban ? normalizeIban(rawIban) : null;

    // A time already read from the date cell wins; otherwise ING-style
    // exports carry one in the description's "Datum/Tijd" field.
    const descriptionTime = hasPreciseTime ? null : extractTransactionTime(description);
    if (date && descriptionTime) {
      date = `${date.slice(0, 10)}T${descriptionTime}.000Z`;
      hasPreciseTime = true;
    }

    const recurringReference = extractRecurringReference(description);
    const reference = mapping.reference ? cleanField(raw[mapping.reference]) : null;
    const rejectReason =
      reasons.length > 0 ? reasons[0].charAt(0).toUpperCase() + reasons.join("; ").slice(1) : null;

    return {
      raw,
      date,
      amount,
      recipient,
      description,
      counterpartyIban,
      hasPreciseTime,
      recurringReference,
      reference,
      valid: rejectReason === null,
      rejectReason,
    };
  });
}

// The one place valid and invalid rows are separated. Every parsed row lands
// in exactly one of the two lists, so `rows.length + rejected.length` always
// equals the number of rows the file parser produced. `rowNumber` counts
// data rows (the header isn't row 1).
export function splitMappedRows(
  mapped: MappedRow[],
  mapping: ColumnMapping,
): { rows: ImportRow[]; rejected: RejectedRow[] } {
  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  mapped.forEach((r, i) => {
    if (r.valid) {
      rows.push({
        date: r.date!,
        amount: r.amount!,
        recipient: r.recipient,
        description: r.description,
        counterpartyIban: r.counterpartyIban,
        hasPreciseTime: r.hasPreciseTime,
        recurringReference: r.recurringReference,
        bankReference: r.reference,
      });
    } else {
      rejected.push({
        rowNumber: i + 1,
        reason: r.rejectReason ?? "Unknown problem with this row",
        date: (mapping.date ? r.raw[mapping.date] : "")?.trim() ?? "",
        amount: (mapping.amount ? r.raw[mapping.amount] : "")?.trim() ?? "",
        recipient: (mapping.recipient ? r.raw[mapping.recipient] : "")?.trim() ?? "",
      });
    }
  });
  return { rows, rejected };
}

// ---- Column roles (the "Use as…" menu on the file preview) -----------------

export type ColumnRole = (typeof MAPPING_COLUMN_KEYS)[number];

export const COLUMN_ROLE_LABELS: Record<ColumnRole, string> = {
  date: "Date",
  amount: "Amount",
  recipient: "Recipient",
  description: "Description",
  counterpartyIban: "Counterparty account",
  reference: "Bank reference",
  sign: "Debit/credit",
};

// The roles a column currently plays, in menu order.
export function rolesForColumn(mapping: ColumnMapping, column: string): ColumnRole[] {
  return MAPPING_COLUMN_KEYS.filter((k) => mapping[k] === column);
}

// Gives `column` the role (taking it from whichever column had it), or, when
// the column already has that role, takes it away. `null` = "Not used": the
// column loses every role.
export function assignColumnRole(mapping: ColumnMapping, column: string, role: ColumnRole | null): ColumnMapping {
  const next = { ...mapping };
  if (role === null) {
    for (const k of MAPPING_COLUMN_KEYS) if (next[k] === column) next[k] = null;
    return next;
  }
  next[role] = next[role] === column ? null : column;
  return next;
}
