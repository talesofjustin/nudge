import type { DecimalSeparator } from "@/lib/supabase/database.types";
import { extractCounterpartyIban, extractTransactionTime, extractRecurringReference } from "@/lib/parse-raw-description";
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
  const lower = headers.map((h) => h.toLowerCase());
  for (const hint of hints) {
    const idx = lower.findIndex((h) => h.includes(hint));
    if (idx !== -1) return headers[idx];
  }
  return null;
}

export function guessColumnMapping(headers: string[]): ColumnMapping {
  return {
    date: guessColumn(headers, DATE_HINTS),
    amount: guessColumn(headers, AMOUNT_HINTS),
    recipient: guessColumn(headers, RECIPIENT_HINTS),
    description: guessColumn(headers, DESCRIPTION_HINTS),
    sign: guessColumn(headers, SIGN_HINTS),
    counterpartyIban: guessColumn(headers, COUNTERPARTY_IBAN_HINTS),
    reference: guessColumn(headers, REFERENCE_HINTS),
  };
}

// Distinct non-empty values seen in a column — used to populate the
// "which value means expense" picker once a sign column is chosen.
export function distinctValues(rows: ParsedRow[], column: string): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const value = row[column]?.trim();
    if (value) seen.add(value);
  }
  return Array.from(seen);
}

const EXPENSE_VALUE_HINTS = ["af", "debit", "dr", "out", "withdrawal", "expense", "d"];

// Best-effort guess at which distinct sign-column value means "money out".
// Always user-confirmable/overridable in the mapping step.
export function guessExpenseValue(values: string[]): string | null {
  const lower = values.map((v) => v.toLowerCase().trim());
  for (const hint of EXPENSE_VALUE_HINTS) {
    const idx = lower.findIndex((v) => v === hint);
    if (idx !== -1) return values[idx];
  }
  return values[0] ?? null;
}

// Scans sample values to guess whether "," or "." is the decimal separator.
// Returns null when inconclusive (e.g. all-integer amounts) rather than
// silently guessing — callers should fall back to a stored preference.
export function guessDecimalSeparator(samples: string[]): DecimalSeparator | null {
  let commaScore = 0;
  let periodScore = 0;

  for (const raw of samples) {
    const value = raw?.trim();
    if (!value) continue;
    const lastComma = value.lastIndexOf(",");
    const lastPeriod = value.lastIndexOf(".");
    if (lastComma === -1 && lastPeriod === -1) continue;

    if (lastComma > lastPeriod) {
      const decimals = value.length - lastComma - 1;
      if (decimals >= 1 && decimals <= 2) commaScore++;
    } else if (lastPeriod > lastComma) {
      const decimals = value.length - lastPeriod - 1;
      if (decimals >= 1 && decimals <= 2) periodScore++;
    }
  }

  if (commaScore === 0 && periodScore === 0) return null;
  return commaScore > periodScore ? "comma" : "period";
}

// Tolerant amount parser: strips currency symbols/whitespace, treats
// parenthesised values as negative (accounting notation), and interprets
// "," vs "." as the decimal separator per the caller's locale setting.
export function parseAmount(
  raw: string | undefined,
  decimalSeparator: DecimalSeparator = "period",
): number | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;

  let negative = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    negative = true;
    value = value.slice(1, -1);
  }

  value = value.replace(/[^0-9.,\-+]/g, "");
  if (!value) return null;

  value =
    decimalSeparator === "comma"
      ? value.replace(/\./g, "").replace(",", ".")
      : value.replace(/,/g, "");

  const parsed = Number(value);
  if (Number.isNaN(parsed)) return null;
  return negative ? -Math.abs(parsed) : parsed;
}

// Tolerant date parser. Handles ISO (YYYY-MM-DD), unseparated YYYYMMDD (e.g.
// ING NL exports), day-first DD-MM-YYYY / DD.MM.YYYY (Knab), and MM/DD/YYYY explicitly, then falls back to the native
// parser for anything else recognisable (e.g. "Jan 5, 2026"). Slash-separated
// dates are assumed US-style (MM/DD/YYYY) — genuinely ambiguous otherwise.
// `timezone` (an IANA identifier) only affects the free-text fallback branch:
// the explicit patterns parse calendar digits directly and are timezone-
// independent.
export function parseDate(raw: string | undefined, timezone = "UTC"): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})/;
  if (iso.test(value)) {
    const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }

  const compact = /^(\d{4})(\d{2})(\d{2})$/;
  const compactMatch = value.match(compact);
  if (compactMatch) {
    const [, y, m, d] = compactMatch;
    const date = new Date(`${y}-${m}-${d}T00:00:00Z`);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }

  // Day-first with a dash or dot (Knab "24-11-2026", "24.11.2026"). Must be
  // handled explicitly: left to the native fallback below, "24-11-2026" is
  // rejected and "05-11-2026" is silently read as May 11th. An impossible
  // date (31-02-2026, 13th month) is rejected rather than rolled over.
  const european = value.match(/^(\d{1,2})[-.](\d{1,2})[-.](\d{4})(?!\d)/);
  if (european) {
    const [, d, m, y] = european;
    const day = Number(d);
    const month = Number(m);
    const date = new Date(Date.UTC(Number(y), month - 1, day));
    if (date.getUTCFullYear() === Number(y) && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return date.toISOString();
    }
    return null;
  }

  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/;
  const slashMatch = value.match(slash);
  if (slashMatch) {
    const [, m, d, y] = slashMatch;
    const year = y.length === 2 ? `20${y}` : y;
    const date = new Date(
      `${year}-${m.padStart(2, "0")}-${d.padStart(2, "0")}T00:00:00Z`,
    );
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }

  const fallback = new Date(value);
  if (!Number.isNaN(fallback.getTime())) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(fallback);
      const y = parts.find((p) => p.type === "year")?.value;
      const m = parts.find((p) => p.type === "month")?.value;
      const d = parts.find((p) => p.type === "day")?.value;
      if (y && m && d) {
        const date = new Date(`${y}-${m}-${d}T00:00:00Z`);
        if (!Number.isNaN(date.getTime())) return date.toISOString();
      }
    } catch {
      // Invalid/unrecognised timezone identifier — fall through to UTC.
    }
    const utc = new Date(
      Date.UTC(fallback.getFullYear(), fallback.getMonth(), fallback.getDate()),
    );
    return utc.toISOString();
  }

  return null;
}

function cleanField(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export type MapRowsOptions = {
  decimalSeparator: DecimalSeparator;
  timezone: string;
  // Which value in the sign column means "money out". Null = ignore the
  // sign column (if any) and trust the amount column's own sign.
  expenseValue: string | null;
};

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

export function mapRows(
  rows: ParsedRow[],
  mapping: ColumnMapping,
  options: MapRowsOptions,
): MappedRow[] {
  return rows.map((raw) => {
    let date = mapping.date ? parseDate(raw[mapping.date], options.timezone) : null;
    let amount = mapping.amount
      ? parseAmount(raw[mapping.amount], options.decimalSeparator)
      : null;

    const reasons: string[] = [];
    if (!mapping.date) reasons.push("no date column is mapped");
    else if (date === null) {
      const rawDate = raw[mapping.date]?.trim();
      reasons.push(rawDate ? `date "${rawDate}" isn't a recognised date` : "date is empty");
    }
    if (!mapping.amount) reasons.push("no amount column is mapped");
    else if (amount === null) {
      const rawAmount = raw[mapping.amount]?.trim();
      reasons.push(rawAmount ? `amount "${rawAmount}" isn't a number` : "amount is empty");
    }

    if (amount !== null && mapping.sign && options.expenseValue !== null) {
      const signValue = raw[mapping.sign]?.trim();
      if (!signValue) {
        // Without this the row would silently be treated as income.
        reasons.push("the debit/credit column is empty, so the sign can't be determined");
        amount = null;
      } else {
        amount = signValue === options.expenseValue ? -Math.abs(amount) : Math.abs(amount);
      }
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

    const time = extractTransactionTime(description);
    let hasPreciseTime = false;
    if (date && time) {
      date = `${date.slice(0, 10)}T${time}.000Z`;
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
