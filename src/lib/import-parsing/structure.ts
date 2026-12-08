// Is this CSV a transaction table at all? Looked at on the raw rows, before
// any header/mapping step, so report files (metadata block, header row,
// footer) never reach the mapping step as a wall of red rows.

export type CsvStructure =
  | { kind: "ok" }
  | { kind: "empty" }
  // A table header row exists but nothing underneath is a transaction.
  | { kind: "no-transactions" }
  // Not a transaction table: show the first raw lines instead.
  | { kind: "no-table"; preview: string[] };

export const NO_TRANSACTIONS_MESSAGE =
  "This file contains no transactions. Check the report period or export a different report.";
export const NO_TABLE_MESSAGE = "We couldn't find a transaction table in this file.";

const DATE_CELL = /^\d{1,4}[-/. ]\d{1,2}[-/. ]\d{1,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$|^\d{8}$/;
const AMOUNT_CELL = /^[-+(]?\s*(?:€|\$|eur|usd)?\s*[-+]?\d[\d.,' ]*[.,]\d{1,2}\s*(?:€|\$|eur|usd)?\)?$/i;
const HEADER_WORDS =
  /^(date|datum|booking ?date|boekdatum|transaction ?date|amount|bedrag|bruto|gross|netto|net|waarde|value|description|omschrijving|name|naam|iban|credit|debet|debit)/i;

function cells(row: string[]): string[] {
  return row.map((c) => (c ?? "").trim()).filter((c) => c !== "");
}

function isDataRow(row: string[]): boolean {
  const c = cells(row);
  const dates = c.filter((x) => DATE_CELL.test(x)).length;
  const amounts = c.filter((x) => AMOUNT_CELL.test(x) && !DATE_CELL.test(x)).length;
  return dates >= 1 && amounts >= 1;
}

// A column-header row: several cells, at least two of which are recognised
// header words and none a date or amount.
function isHeaderRow(row: string[]): boolean {
  const c = cells(row);
  if (c.length < 3) return false;
  if (c.some((x) => DATE_CELL.test(x) || AMOUNT_CELL.test(x))) return false;
  return c.filter((x) => HEADER_WORDS.test(x)).length >= 2;
}

export function analyzeCsvStructure(rows: string[][]): CsvStructure {
  const filled = rows.filter((r) => cells(r).length > 0);
  if (filled.length === 0) return { kind: "empty" };
  if (filled.some(isDataRow)) return { kind: "ok" };
  if (filled.some(isHeaderRow)) return { kind: "no-transactions" };
  return {
    kind: "no-table",
    preview: filled.slice(0, 5).map((r) => r.map((c) => (c ?? "").trim()).join(", ")),
  };
}
