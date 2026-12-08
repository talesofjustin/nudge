import { test } from "node:test";
import assert from "node:assert/strict";
import Papa from "papaparse";
import {
  assignColumnRole,
  guessColumnMappingWithNotes,
  resolveSavedMapping,
  rolesForColumn,
  type ParsedRow,
} from "./csv";
import { detectAmountColumn, nameBlankHeader, normalizeHeader, resolveHeader } from "./import-parsing";

// Synthetic 18-column export shaped like a PayPal "Transacties" CSV: trailing
// spaces on "Bruto " and "Kosten ", unpadded month-first dates. One extra
// empty header at the end to cover "(column 19)". Not real data.
const HEADER = [
  "Datum",
  "Tijd",
  "Tijdzone",
  "Omschrijving",
  "Valuta",
  "Bruto ",
  "Kosten ",
  "Netto",
  "Saldo",
  "Transactiereferentie",
  "Van e-mailadres",
  "Naam",
  "Naam bank",
  "Bankrekening",
  "Verzendkosten",
  "Btw",
  "Factuurreferentie",
  "Reference Txn ID",
  "",
];

function fixture(n = 12): string {
  const lines = [HEADER.map((h) => `"${h}"`).join(",")];
  for (let i = 0; i < n; i++) {
    const day = (i % 28) + 1;
    lines.push(
      [
        `5/${day}/2026`,
        "10:0" + (i % 10) + ":00",
        "CEST",
        "Betaling",
        "EUR",
        `"-${i + 1},50"`,
        '"0,00"',
        `"-${i + 1},50"`,
        `"${100 + i},00"`,
        `TX${1000 + i}`,
        "a@example.com",
        `Shop ${i}`,
        "",
        "",
        '"0,00"',
        '"0,00"',
        "",
        "",
        "",
      ].join(","),
    );
  }
  return lines.join("\n");
}

function parse(csv: string) {
  const r = Papa.parse<ParsedRow>(csv, { header: true, skipEmptyLines: true, transformHeader: nameBlankHeader });
  return { headers: r.meta.fields ?? [], rows: r.data };
}

test("all 19 columns come through, with the empty header named by position", () => {
  const { headers, rows } = parse(fixture());
  assert.equal(headers.length, 19);
  assert.equal(headers[5], "Bruto ");
  assert.equal(headers[18], "(column 19)");
  assert.equal(rows.length, 12);
});

test("header matching ignores trailing spaces, case and accents", () => {
  assert.equal(normalizeHeader("  Bruto  "), "bruto");
  assert.equal(normalizeHeader("Référence"), "reference");
  assert.equal(resolveHeader("Bruto", ["Datum", "Bruto "]), "Bruto ");
  assert.equal(resolveHeader("bruto ", ["Datum", "Bruto"]), "Bruto");
  assert.equal(resolveHeader("Netto", ["Datum", "Bruto"]), null);
});

test("guessed mapping and amount column work on trailing-space headers", () => {
  const { headers, rows } = parse(fixture());
  const { mapping, notes } = guessColumnMappingWithNotes(headers, rows);
  assert.equal(mapping.date, "Datum");
  assert.equal(mapping.amount, "Bruto ");
  assert.equal(mapping.description, "Omschrijving");
  assert.ok(notes.some((n) => n.includes("Netto")));
  assert.equal(detectAmountColumn(headers, rows, ["Datum"])?.column, "Bruto ");
});

test("saved mapping still matches when a trailing space is added or dropped", () => {
  const { headers } = parse(fixture());
  const saved = { date: "Datum", amount: "Bruto", recipient: "Naam ", description: null, sign: null, counterpartyIban: null };
  const { mapping, missing } = resolveSavedMapping(saved, headers);
  assert.deepEqual(missing, []);
  assert.equal(mapping.amount, "Bruto ");
  assert.equal(mapping.recipient, "Naam");
  assert.equal(mapping.description, null);

  const gone = resolveSavedMapping({ ...saved, amount: "Gross" }, headers);
  assert.deepEqual(gone.missing, ["Gross"]);
});

test("click-to-assign moves a role and keeps one source of truth", () => {
  const { headers, rows } = parse(fixture());
  const start = guessColumnMappingWithNotes(headers, rows).mapping;
  assert.deepEqual(rolesForColumn(start, "Bruto "), ["amount"]);

  // Use "Netto" as amount: the role moves away from "Bruto ".
  const moved = assignColumnRole(start, "Netto", "amount");
  assert.equal(moved.amount, "Netto");
  assert.deepEqual(rolesForColumn(moved, "Bruto "), []);
  assert.deepEqual(rolesForColumn(moved, "Netto"), ["amount"]);

  // Picking the role a column already has takes it away.
  assert.equal(assignColumnRole(moved, "Netto", "amount").amount, null);

  // "Not used" clears every role of the column, leaves the others alone.
  const both = assignColumnRole(moved, "Naam", "description");
  const cleared = assignColumnRole(both, "Naam", null);
  assert.equal(cleared.recipient, null);
  assert.equal(cleared.description, null);
  assert.equal(cleared.amount, "Netto");
  assert.equal(start.amount, "Bruto ", "original mapping is not mutated");
});
