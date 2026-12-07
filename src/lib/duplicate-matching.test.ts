import { test } from "node:test";
import assert from "node:assert/strict";
import { clusterByIdentifiers, explainMatch, extractIdentifiers, identifierConflict } from "./duplicate-matching";

const row = (raw: string | null, id = raw ?? "none") => ({ id, rawDescription: raw, description: null });

// ---- the two real-world cases, with synthetic text --------------------

test("different clock time AND transaction id -> not duplicates", () => {
  const a = row("Naam: Savings Omschrijving: Overboeking 15:57 Transactie: W00290", "a");
  const b = row("Naam: Savings Omschrijving: Overboeking 16:00 Transactie: D00286", "b");
  const conflict = identifierConflict(extractIdentifiers(a.rawDescription), extractIdentifiers(b.rawDescription));
  assert.equal(conflict?.kind, "time");
  assert.deepEqual(clusterByIdentifiers([a, b]).map((c) => c.length), [1, 1]);
});

test("a different transaction id alone separates the rows", () => {
  const a = row("Overboeking Transactie: W00290", "a");
  const b = row("Overboeking Transactie: D00286", "b");
  assert.equal(identifierConflict(extractIdentifiers(a.rawDescription), extractIdentifiers(b.rawDescription))?.kind, "reference");
  assert.deepEqual(clusterByIdentifiers([a, b]).map((c) => c.length), [1, 1]);
});

test("a different account number (labelled or bare) separates the rows", () => {
  const bare = [row("Naar spaarrekening L11179327", "a"), row("Naar spaarrekening Z14520826", "b")];
  assert.equal(clusterByIdentifiers(bare).length, 2);
  const labelled = [row("Spaarrekening: L11179327", "a"), row("Spaarrekening: Z14520826", "b")];
  assert.equal(clusterByIdentifiers(labelled).length, 2);
  assert.equal(identifierConflict(extractIdentifiers(bare[0].rawDescription), extractIdentifiers(bare[1].rawDescription))?.kind, "account number");
});

test("a different time alone separates the rows (14:05 vs 14:06)", () => {
  assert.equal(clusterByIdentifiers([row("Pinbetaling 14:05", "a"), row("Pinbetaling 14:06", "b")]).length, 2);
});

// ---- still grouped ----------------------------------------------------

test("identical descriptions stay grouped, and say so", () => {
  const rows = [row("Naam: Shop Omschrijving: Coffee 12:00 Transactie: W00290", "a"), row("Naam: Shop Omschrijving: Coffee 12:00 Transactie: W00290", "b")];
  assert.deepEqual(clusterByIdentifiers(rows).map((c) => c.length), [2]);
  assert.equal(explainMatch(rows, "date-only"), "Matched on date, amount and recipient; descriptions are identical");
});

test("only identifiers both rows have are compared", () => {
  // one row has a time and a reference, the other has neither
  assert.deepEqual(clusterByIdentifiers([row("Coffee 12:00 Transactie: W00290", "a"), row("Coffee", "b")]).map((c) => c.length), [2]);
  // each has a different kind of identifier: nothing in common to contradict
  assert.deepEqual(clusterByIdentifiers([row("Coffee 12:00", "a"), row("Coffee Transactie: W00290", "b")]).map((c) => c.length), [2]);
});

test("same identifiers but different wording is explained", () => {
  const rows = [row("Coffee bar 12:00 Transactie: W00290", "a"), row("Koffie 12:00 Transactie: W00290", "b")];
  assert.deepEqual(clusterByIdentifiers(rows).map((c) => c.length), [2]);
  assert.match(explainMatch(rows, "date-time"), /^Matched on date, time, amount and recipient; descriptions differ in wording but share the same time \(12:00\) and reference \(W00290\)$/);
});

test("rows without any identifiers are explained as such", () => {
  const rows = [row("Coffee", "a"), row("Tea", "b")];
  assert.match(explainMatch(rows, "date-only"), /contain no time, reference or account number/);
});

test("no descriptions at all", () => {
  assert.match(explainMatch([row(null, "a"), row(null, "b")], "date-only"), /none of them has a description/);
  assert.deepEqual(clusterByIdentifiers([row(null, "a"), row(null, "b")]).map((c) => c.length), [2]);
});

// ---- clustering mixes -------------------------------------------------

test("three rows: two compatible ones stay together, the contradicting one leaves", () => {
  const rows = [row("Pin 15:57", "a"), row("Pin 16:00", "b"), row("Pin", "c")];
  const clusters = clusterByIdentifiers(rows);
  assert.deepEqual(clusters.map((c) => c.map((r) => r.id)), [["a", "c"], ["b"]]);
});

test("falls back to description when there is no raw description", () => {
  const a = { id: "a", rawDescription: null, description: "Pin 15:57" };
  const b = { id: "b", rawDescription: null, description: "Pin 16:00" };
  assert.equal(clusterByIdentifiers([a, b]).length, 2);
});

// ---- extraction details -----------------------------------------------

test("times are normalised and not confused with other numbers", () => {
  assert.deepEqual(extractIdentifiers("om 9:05 en 15:57:30 op 01-06-2026").time, ["09:05", "15:57"]);
  assert.deepEqual(extractIdentifiers("bedrag 1.234,56 factuur 2026").time, []);
});

test("references and account numbers need a label (or the bare account shape)", () => {
  assert.deepEqual(extractIdentifiers("Transactie: w00290").reference, ["W00290"]);
  assert.deepEqual(extractIdentifiers("Kenmerk: AB-12345").reference, ["AB-12345"]);
  assert.deepEqual(extractIdentifiers("Coffee W00290").reference, []);
  assert.deepEqual(extractIdentifiers("Rekeningnummer 123456789")["account number"], ["123456789"]);
  assert.deepEqual(extractIdentifiers("Contractnummer: ABCD")["account number"], []);
});
