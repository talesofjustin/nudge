// Amount and sign parsing for imports — the only place amount strings are
// interpreted. Like dates, the separators are decided per FILE from the whole
// column: "1.500" is 1500 in one file and 1.5 in another, and only the other
// values in the column can say which.

import type { DecimalSeparator, ThousandsSeparator } from "@/lib/supabase/database.types";
import { DATE_FORMAT_CANDIDATES, parseDateCell } from "./dates";
import { normalizeHeader } from "./headers";

export type AmountFormat = { decimal: DecimalSeparator; thousands: ThousandsSeparator };

const CHARS: Record<Exclude<ThousandsSeparator, "none"> | DecimalSeparator, string> = {
  comma: ",",
  period: ".",
  space: " ",
  apostrophe: "'",
};

export const DECIMAL_OPTIONS: { value: DecimalSeparator; label: string }[] = [
  { value: "comma", label: "Comma  (12,50)" },
  { value: "period", label: "Period  (12.50)" },
];

export const THOUSANDS_OPTIONS: { value: ThousandsSeparator; label: string }[] = [
  { value: "none", label: "None  (1250)" },
  { value: "period", label: "Period  (1.250)" },
  { value: "comma", label: "Comma  (1,250)" },
  { value: "space", label: "Space  (1 250)" },
  { value: "apostrophe", label: "Apostrophe  (1'250)" },
];

// Fixed order = tie-break order when several formats read a file the same way.
const ALL_FORMATS: AmountFormat[] = (["comma", "period"] as const).flatMap((decimal) =>
  (["none", "period", "comma", "space", "apostrophe"] as const)
    .filter((thousands) => thousands === "none" || CHARS[thousands] !== CHARS[decimal])
    .map((thousands) => ({ decimal, thousands })),
);

const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const regexCache = new Map<string, RegExp>();
function formatRegex(format: AmountFormat): RegExp {
  const key = `${format.decimal}|${format.thousands}`;
  let re = regexCache.get(key);
  if (!re) {
    const dec = escape(CHARS[format.decimal]);
    const plain = `\\d+(?:${dec}\\d+)?`;
    const grouped =
      format.thousands === "none"
        ? null
        : `\\d{1,3}(?:${escape(CHARS[format.thousands])}\\d{3})+(?:${dec}\\d+)?`;
    re = new RegExp(`^(?:${grouped ? `${grouped}|` : ""}${plain})$`);
    regexCache.set(key, re);
  }
  return re;
}

// Pulls the number out of a cell: strips currency symbols/words and reads
// the sign markers banks use (leading/trailing minus, parentheses). Null when
// there is no single number in the cell.
export function extractAmountCore(raw: string | null | undefined): { core: string; negative: boolean } | null {
  const s = (raw ?? "").replace(/[  ]/g, " ").trim();
  if (!s) return null;
  const m = s.match(/\d[\d.,' ]*/);
  if (!m || m.index === undefined) return null;
  const core = m[0].replace(/[.,' ]+$/, "");
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length);
  if (/\d/.test(after) || /\d/.test(before)) return null;
  const negative =
    (/^\s*\(/.test(s) && /\)\s*$/.test(s)) || /[-−–]/.test(before) || /^\s*[-−–]/.test(after);
  return { core, negative };
}

function valueOf(core: string, format: AmountFormat): number {
  let digits = core;
  if (format.thousands !== "none") digits = digits.split(CHARS[format.thousands]).join("");
  digits = digits.replace(CHARS[format.decimal], ".");
  return Number(digits);
}

export type AmountParse =
  | { ok: true; value: number }
  | { ok: false; reason: "empty" | "format" };

// One cell under one format; the value carries the cell's own sign.
export function parseAmountCell(raw: string | null | undefined, format: AmountFormat): AmountParse {
  if (!raw?.trim()) return { ok: false, reason: "empty" };
  const parts = extractAmountCore(raw);
  if (!parts || !formatRegex(format).test(parts.core)) return { ok: false, reason: "format" };
  const value = valueOf(parts.core, format);
  return { ok: true, value: parts.negative ? -value : value };
}

export type AmountColumnCheck = {
  total: number;
  matched: number;
  failures: { index: number; value: string }[];
};

export function checkAmountColumn(values: (string | undefined)[], format: AmountFormat): AmountColumnCheck {
  const failures: AmountColumnCheck["failures"] = [];
  let total = 0;
  values.forEach((raw, index) => {
    const value = raw?.trim();
    if (!value) return;
    total++;
    if (!parseAmountCell(value, format).ok) failures.push({ index, value });
  });
  return { total, matched: total - failures.length, failures };
}

export type AmountDetection =
  | { status: "empty" }
  // `usesSeparators` false means the file has only whole numbers, so the
  // separators couldn't be learned from it (the format returned is arbitrary).
  | { status: "detected"; format: AmountFormat; usesSeparators: boolean }
  | { status: "ambiguous"; readings: { format: AmountFormat; example: { raw: string; value: number } }[] }
  | { status: "none" };

export function detectAmountFormat(values: (string | undefined)[]): AmountDetection {
  const present = values.map((v) => v?.trim() ?? "").filter(Boolean);
  if (present.length === 0) return { status: "empty" };

  const cores = present.map((v) => extractAmountCore(v));
  if (cores.some((c) => c === null)) return { status: "none" };
  const parts = cores as { core: string; negative: boolean }[];

  const survivors = ALL_FORMATS.filter((f) => parts.every((p) => formatRegex(f).test(p.core)));
  if (survivors.length === 0) return { status: "none" };

  // Formats that read every value to the same number are one reading.
  const vectors = survivors.map((f) => parts.map((p) => valueOf(p.core, f)));
  const groups: number[] = [];
  vectors.forEach((vec, i) => {
    if (!groups.some((g) => vectors[g].every((v, k) => v === vec[k]))) groups.push(i);
  });

  if (groups.length === 1) {
    return {
      status: "detected",
      format: survivors[groups[0]],
      usesSeparators: parts.some((p) => /[.,' ]/.test(p.core)),
    };
  }

  const exampleAt = vectors[groups[0]].findIndex((v, k) => groups.some((g) => vectors[g][k] !== v));
  return {
    status: "ambiguous",
    readings: groups.map((g) => ({
      format: survivors[g],
      example: { raw: present[exampleAt], value: vectors[g][exampleAt] },
    })),
  };
}

// Mappings saved before thousands separators were stored only knew the
// decimal separator and stripped the opposite character.
export function legacyAmountFormat(decimal: DecimalSeparator): AmountFormat {
  return { decimal, thousands: decimal === "comma" ? "period" : "comma" };
}

// ---- Sign ----------------------------------------------------------------

const EXPENSE_VALUE_HINTS = ["af", "afschrijvingen", "afschrijving", "debit", "debet", "dr", "out", "withdrawal", "expense", "d"];

export function distinctSignValues(values: (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const v of values) {
    const t = v?.trim();
    if (t) seen.add(t);
  }
  return Array.from(seen);
}

// Best-effort guess at which value in a sign column means "money out";
// always confirmable in the mapping step.
export function guessExpenseValue(values: string[]): string | null {
  const lower = values.map((v) => v.toLowerCase().trim());
  for (const hint of EXPENSE_VALUE_HINTS) {
    const idx = lower.indexOf(hint);
    if (idx !== -1) return values[idx];
  }
  return values[0] ?? null;
}

export type SignResult = { ok: true; amount: number } | { ok: false; reason: string };

// Combines a parsed amount with a separate debit/credit cell. Without a sign
// column (expenseValue null) the amount keeps its own sign.
export function applySign(amount: number, signCell: string | undefined, expenseValue: string | null, invert: boolean): SignResult {
  let result = amount;
  if (expenseValue !== null) {
    const sign = signCell?.trim();
    if (!sign) return { ok: false, reason: "the debit/credit column is empty, so the sign can't be determined" };
    result = sign === expenseValue ? -Math.abs(amount) : Math.abs(amount);
  }
  return { ok: true, amount: invert ? -result : result };
}

// Shown when a whole file lands on one side, which almost always means the
// sign setup is wrong rather than the bank only sending one kind of row.
export function signWarning(amounts: number[], usesSignColumn: boolean): string | null {
  if (amounts.length < 5) return null;
  const hint = usesSignColumn
    ? "Check which value means money out, or flip the signs."
    : "If your bank has a separate debit/credit column, choose it; otherwise flip the signs.";
  if (amounts.every((a) => a > 0)) return `Every amount would import as income. ${hint}`;
  if (amounts.every((a) => a < 0)) return `Every amount would import as an expense. ${hint}`;
  return null;
}

// ---- Amount column ---------------------------------------------------------

// Columns that parse as numbers but are never the amount.
const NOT_AMOUNT_HEADER =
  /datum|date|tijd|time|ref|\bid\b|nummer|number|iban|rekening|account|saldo|balance|fee|kosten|tarief|commissie|code|valuta|currency/i;

// Header preference, best first: gross before net, because net is after fees.
const AMOUNT_HEADER_PREFERENCE: RegExp[] = [
  /bedrag/i,
  /bruto|gross/i,
  /amount/i,
  /netto|(^|[^a-z])net([^a-z]|$)/i,
  /waarde|value/i,
  /credit|debet|debit/i,
];
const GROSS = AMOUNT_HEADER_PREFERENCE[1];
const NET = AMOUNT_HEADER_PREFERENCE[3];

// Share of rows that must hold a readable number for a column to count.
const NUMERIC_SHARE = 0.95;

// A cell that is a number and nothing else (currency marks and signs aside).
// Stricter than parseAmountCell, which tolerates text around the number:
// "Shop 3" must not make a name column look like amounts.
function isPlainNumber(raw: string | undefined): boolean {
  const rest = (raw ?? "")
    .replace(/EUR|USD|GBP|[€$£()+\-−–\s  ]/gi, "")
    .trim();
  return /^\d[\d.,']*$/.test(rest);
}

function numericShare(values: (string | undefined)[]): number {
  if (values.length === 0) return 0;
  let best = 0;
  for (const format of ALL_FORMATS) {
    let n = 0;
    for (const v of values) {
      if (!isPlainNumber(v)) continue;
      const parts = extractAmountCore(v);
      if (parts && formatRegex(format).test(parts.core)) n++;
    }
    best = Math.max(best, n);
  }
  return best / values.length;
}

function looksLikeDates(values: (string | undefined)[]): boolean {
  const present = values.filter((v) => v?.trim());
  if (present.length === 0) return false;
  return DATE_FORMAT_CANDIDATES.some(
    (c) => present.filter((v) => parseDateCell(v, c.pattern).ok).length >= present.length * NUMERIC_SHARE,
  );
}

export type AmountColumnGuess = {
  column: string;
  // Set when the file also has a net column next to the gross one chosen.
  note: string | null;
};

// Picks the amount column from the CONTENT first (nearly every row must hold
// a number; date, reference, id and balance columns are skipped) and uses the
// header only to choose between columns that qualify. `exclude` are columns
// already taken by other fields.
export function detectAmountColumn(
  headers: string[],
  rows: Record<string, string>[],
  exclude: (string | null)[] = [],
): AmountColumnGuess | null {
  if (rows.length === 0) return null;
  const qualifying = headers.filter((h) => {
    if (exclude.includes(h) || NOT_AMOUNT_HEADER.test(normalizeHeader(h))) return false;
    const values = rows.map((r) => r[h]);
    return numericShare(values) >= NUMERIC_SHARE && !looksLikeDates(values);
  });
  if (qualifying.length === 0) return null;

  const rank = (h: string) => {
    const i = AMOUNT_HEADER_PREFERENCE.findIndex((re) => re.test(normalizeHeader(h)));
    return i === -1 ? AMOUNT_HEADER_PREFERENCE.length : i;
  };
  const column = [...qualifying].sort((x, y) => rank(x) - rank(y) || headers.indexOf(x) - headers.indexOf(y))[0];

  const net = GROSS.test(normalizeHeader(column)) ? qualifying.find((h) => NET.test(normalizeHeader(h))) : undefined;
  return {
    column,
    note: net
      ? `Amount column: “${column}” (gross). “${net}” (net, after fees) is also in this file — switch the Amount column below if you want net instead.`
      : null,
  };
}

export type CurrencyWarning = { column: string; total: number; other: number; currencies: string[] };

// A Currency/Valuta column holding anything but EUR: amounts are never
// converted, so the user has to know.
export function detectForeignCurrency(headers: string[], rows: Record<string, string>[]): CurrencyWarning | null {
  const column = headers.find((h) => /^(valuta|currency|munt)\b/.test(normalizeHeader(h)));
  if (!column) return null;
  const foreign = new Map<string, number>();
  let other = 0;
  for (const r of rows) {
    const c = r[column]?.trim().toUpperCase();
    if (!c || c === "EUR" || c === "€" || c === "EURO") continue;
    other++;
    foreign.set(c, (foreign.get(c) ?? 0) + 1);
  }
  return other === 0 ? null : { column, total: rows.length, other, currencies: Array.from(foreign.keys()) };
}
