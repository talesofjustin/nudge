import { test } from "node:test";
import assert from "node:assert/strict";
import Papa from "papaparse";
import { guessColumnMapping, mapRows, splitMappedRows, type ParsedRow } from "./csv";
import { parseDateCell, resolveParseSettings } from "./import-parsing";
import { markDuplicates, tallyRows, type ExistingEntry, type ImportRow } from "./import-matching";

// Synthetic, Knab-shaped export: semicolons, DD-MM-YYYY dates, integer
// amounts without a decimal comma, a sign column, a blank " " IBAN on card
// payments. No real bank data.
const HEADER =
  "Rekeningnummer;Transactiedatum;Valutacode;CreditDebet;Bedrag;Tegenrekeningnummer;Tegenrekeninghouder;Valutadatum;Betaalwijze;Omschrijving;Type betaling;Machtigingsnummer;Incassant ID;Referentie;Boekdatum";

function line(f: { date: string; sign: "Af" | "Bij"; amount: string; iban?: string; name: string; ref: string }): string {
  const cd = f.sign === "Af" ? "Afschrijvingen" : "Bijschrijvingen";
  return `NL00KNAB0000000000;${f.date};EUR;${cd};${f.amount};${f.iban ?? " "};${f.name};${f.date};iDEAL;Order 1;;;;${f.ref};${f.date}`;
}

const FILE_LINES = [
  line({ date: "24-11-2026", sign: "Af", amount: "2639", name: "Acme Sales B.V.", ref: "R000000000000001" }),
  line({ date: "05-11-2026", sign: "Af", amount: "7", name: "Corner Shop", ref: "R000000000000002" }),
  line({ date: "09-11-2026", sign: "Af", amount: "2000", iban: "55107992", name: "Brand Co", ref: "R000000000000003" }),
  line({ date: "09-11-2026", sign: "Bij", amount: "2000", iban: "55107992", name: "Brand Co", ref: "R000000000000004" }),
  line({ date: "03-11-2026", sign: "Af", amount: "150", name: "Fuel Stop", ref: "R000000000000005" }),
  line({ date: "03-11-2026", sign: "Bij", amount: "150", name: "Fuel Stop", ref: "R000000000000006" }),
  // Three identical charges on one day (distinct bank references).
  line({ date: "12-11-2026", sign: "Af", amount: "4,50", name: "Coffee Bar", ref: "R000000000000007" }),
  line({ date: "12-11-2026", sign: "Af", amount: "4,50", name: "Coffee Bar", ref: "R000000000000008" }),
  line({ date: "12-11-2026", sign: "Af", amount: "4,50", name: "Coffee Bar", ref: "R000000000000009" }),
  // Unreadable rows: impossible date, empty amount.
  line({ date: "31-02-2026", sign: "Af", amount: "10", name: "Bad Date", ref: "R000000000000010" }),
  line({ date: "10-11-2026", sign: "Af", amount: "", name: "No Amount", ref: "R000000000000011" }),
].join("\r\n");

function parseFile() {
  const parsed = Papa.parse<ParsedRow>(`${HEADER}\r\n${FILE_LINES}`, { header: true, skipEmptyLines: true });
  const mapping = guessColumnMapping(parsed.meta.fields ?? []);
  const resolution = resolveParseSettings({
    dateValues: parsed.data.map((r) => r[mapping.date!]),
    amountValues: parsed.data.map((r) => r[mapping.amount!]),
    signValues: parsed.data.map((r) => r[mapping.sign!]),
    saved: null,
  });
  // The file has an impossible date, so no format fits every row and the
  // wizard would stop on the mapping step; the user picks the closest one
  // and continues with the listed rejects.
  assert.equal(resolution.dateDetection.status, "none");
  assert.equal(resolution.settings.dateFormat, null);
  const chosen = resolution.dateDetection.status === "none" ? resolution.dateDetection.bestFit!.pattern : null;
  const mapped = mapRows(parsed.data, mapping, { ...resolution.settings, dateFormat: chosen });
  return { parsedTotal: parsed.data.length, mapping, ...splitMappedRows(mapped, mapping) };
}

// What the same rows look like after a round trip through Postgres.
function stored(rows: ImportRow[]): ExistingEntry[] {
  return rows.map((r) => ({
    occurredAt: r.date.replace(".000Z", "+00:00"),
    hasPreciseTime: r.hasPreciseTime,
    amount: r.amount,
    recipient: r.recipient,
    counterpartyIban: r.counterpartyIban,
    bankReference: r.bankReference,
  }));
}

test("mapping guess picks the right Knab columns", () => {
  const { mapping } = parseFile();
  assert.equal(mapping.date, "Transactiedatum");
  assert.equal(mapping.amount, "Bedrag");
  assert.equal(mapping.sign, "CreditDebet");
  assert.equal(mapping.recipient, "Tegenrekeninghouder");
  assert.equal(mapping.description, "Omschrijving");
  assert.equal(mapping.counterpartyIban, "Tegenrekeningnummer");
  assert.equal(mapping.reference, "Referentie");
});

test("DD-MM-YYYY dates are read day-first, never swapped or dropped", () => {
  const ymd = (v: string, f: string) => {
    const r = parseDateCell(v, f);
    return r.ok ? r.iso.slice(0, 10) : null;
  };
  assert.equal(ymd("24-11-2026", "DD-MM-YYYY"), "2026-11-24");
  assert.equal(ymd("05-11-2026", "DD-MM-YYYY"), "2026-11-05"); // not May 11th
  assert.equal(ymd("01.12.2026", "DD.MM.YYYY"), "2026-12-01");
  assert.equal(ymd("31-02-2026", "DD-MM-YYYY"), null);
});

test("integer amounts keep their value and the sign column decides the sign", () => {
  const { rows } = parseFile();
  const big = rows.find((r) => r.recipient === "Acme Sales B.V.");
  assert.equal(big?.amount, -2639);
  assert.equal(big?.date.slice(0, 10), "2026-11-24");
  assert.equal(rows.find((r) => r.recipient === "Corner Shop")?.amount, -7);
  const brand = rows.filter((r) => r.recipient === "Brand Co").map((r) => r.amount);
  assert.deepEqual(brand.sort((a, b) => a - b), [-2000, 2000]);
});

test("a blank IBAN cell is no IBAN, not a match for other blank-IBAN rows", () => {
  const { rows } = parseFile();
  const card = rows.filter((r) => r.recipient === "Fuel Stop");
  assert.equal(card.length, 2);
  for (const r of card) assert.equal(r.counterpartyIban, null);
});

test("unreadable rows are rejected with a reason, not dropped", () => {
  const { rejected, rows, parsedTotal } = parseFile();
  assert.equal(rejected.length, 2);
  assert.match(rejected.find((r) => r.recipient === "Bad Date")!.reason, /31-02-2026.*real calendar date/);
  assert.match(rejected.find((r) => r.recipient === "No Amount")!.reason, /amount is empty/i);
  assert.equal(rows.length + rejected.length, parsedTotal);
});

test("opposite-sign rows with the same day, name and amount are not duplicates of each other", () => {
  const { rows } = parseFile();
  const pair = rows.filter((r) => r.recipient === "Fuel Stop");
  // Only the debit is stored: the credit must still be new.
  const onlyDebit = stored(pair.filter((r) => r.amount < 0));
  const result = markDuplicates(pair, onlyDebit);
  assert.deepEqual(
    pair.map((r, i) => [r.amount, result[i]]),
    pair.map((r) => [r.amount, r.amount < 0]),
  );
});

test("identical rows are compared by count: 3 in file, 2 stored -> 1 new", () => {
  const { rows } = parseFile();
  const coffee = rows.filter((r) => r.recipient === "Coffee Bar");
  assert.equal(coffee.length, 3);

  assert.equal(markDuplicates(coffee, []).filter(Boolean).length, 0, "empty database: all three are new");
  assert.equal(markDuplicates(coffee, stored(coffee.slice(0, 2))).filter(Boolean).length, 2);
  assert.equal(markDuplicates(coffee, stored(coffee)).filter(Boolean).length, 3);

  // Without bank references the match is by count alone.
  const noRefs = coffee.map((r) => ({ ...r, bankReference: null }));
  assert.equal(markDuplicates(noRefs, stored(noRefs.slice(0, 2))).filter(Boolean).length, 2);
});

test("a stored row without a bank reference (imported before the column) still matches", () => {
  const { rows } = parseFile();
  const old = stored(rows).map((e) => ({ ...e, bankReference: null }));
  assert.ok(markDuplicates(rows, old).every(Boolean));
});

test("the bank reference tells apart same-day identical rows", () => {
  const { rows } = parseFile();
  const coffee = rows.filter((r) => r.recipient === "Coffee Bar");
  // Stored: the 2nd and 3rd charge. The 1st (different reference) is new.
  const result = markDuplicates(coffee, stored(coffee.slice(1)));
  assert.equal(result.filter(Boolean).length, 2);
});

test("invariant: new + already imported + rejected === parsed rows, in every scenario", () => {
  const { rows, rejected, parsedTotal } = parseFile();
  const scenarios: ExistingEntry[][] = [
    [],
    stored(rows),
    stored(rows.slice(0, 4)),
    stored(rows.filter((_, i) => i % 2 === 0)),
    stored(rows.slice(6, 8)),
  ];
  for (const existing of scenarios) {
    const dup = markDuplicates(rows, existing);
    assert.equal(dup.length, rows.length, "one verdict per valid row");
    const tally = tallyRows(parsedTotal, dup, rejected.length);
    assert.equal(tally.newCount + tally.alreadyImportedCount + tally.rejectedCount, tally.total);
    assert.ok(tally.balanced);
  }
  // And the check actually detects a lost row.
  assert.equal(tallyRows(parsedTotal + 1, markDuplicates(rows, []), rejected.length).balanced, false);
});

test("re-importing the same file reports 0 new", () => {
  const { rows } = parseFile();
  const dup = markDuplicates(rows, stored(rows));
  assert.equal(dup.filter((d) => !d).length, 0);
});
