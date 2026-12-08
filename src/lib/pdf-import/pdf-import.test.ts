import { test } from "node:test";
import assert from "node:assert/strict";
import { decidePdfAccount, findAccountByContract, parseStatementPages, normalizeContractNumber } from "./index";
import { markDuplicates, tallyRows, type ExistingEntry } from "@/lib/import-matching";
import type { StatementPages } from "./types";

// Synthetic statement text in the shape the extractor produces (one string
// per line, per page). No real data.
const IBAN = "NL00 INGB 0000 0000 01";

const txn = (date: string, name: string, type: string, amount: string) => `${date} ${name} ${type} ${amount}`;
const card = "Kaartnummer: 1111 **** **** 2222";

function newer(opts: { totals?: [string, string] | null; extraLine?: string; transactions?: string[][] } = {}): StatementPages {
  const totals = opts.totals === undefined ? (["7,00", "42,10"] as [string, string]) : opts.totals;
  const page1 = [
    "Afschrift ING Creditcard More",
    "Bekijk je afschrift op ing.nl",
    "Periode",
    "04-11-2026 t/m 03-12-2026",
    "A. Tester",
    "Gekoppelde betaalrekening",
    IBAN,
    "Bestedingsruimte (EUR) Overeenkomstnummer",
    "1.000,00 1234 5678 9012",
    ...(totals ? ["Totaal bij (EUR) Totaal af (EUR)", `${totals[0]} ${totals[1]}`] : []),
    "Op 20-12-2026 schrijven wij €100,00 af van uw ING-rekening NL00 INGB 0000 0000 01.",
    "Geboekt op Naam / Omschrijving Type Bedrag (EUR)",
    txn("05-11-2026", "AFLOSSING", "Incasso", "+5,00"),
    card,
    txn("06-11-2026", "SHOP *ONLINE 12345", "Betaling", "-10,00"),
    "Transactiedatum: 05-11-2026",
    card,
    txn("07-11-2026", "FOREIGN STORE.COM LONDON", "Betaling", "-20,10"),
    "Transactiedatum: 06-11-2026",
    card,
    "Bedrag: 22,00 USD",
    "Koers: 0,91458",
    "Koersopslag (EUR): 0,10",
    ...(opts.extraLine ? [opts.extraLine] : []),
    "Pagina 1 van 2",
    "Wij vallen onder het depositogarantiestelsel.",
    "ING Bank N.V., Bijlmerplein 888, Amsterdam",
    "A-PAYPS02",
  ];
  const page2 = [
    "Afschrift ING Creditcard More",
    "Overeenkomstnummer Periode",
    "1234 5678 9012 04-11-2026 t/m 03-12-2026",
    "Geboekt op Naam / Omschrijving Type Bedrag (EUR)",
    txn("08-11-2026", "COFFEE", "Betaling", "-4,00"),
    "Transactiedatum: 08-11-2026",
    card,
    txn("09-11-2026", "CORRECTIE Tenerife", "Correctie", "+2,00"),
    card,
    txn("10-11-2026", "KAARTBIJDRAGE", "Kosten", "-8,00"),
    card,
    "Pagina 2 van 2",
    "This ING message is only archived, not sent.",
    "A-PAYPS02",
  ];
  return opts.transactions ?? [page1, page2];
}

function older(): StatementPages {
  return [
    [
      "Afschrift Creditcard",
      "Periode",
      "04-05-2026 t/m 03-06-2026",
      "Rekeningnummer",
      IBAN,
      "Overeenkomstnummer",
      "1234 5678 9012",
      "Kredietlimiet (EUR) Bestedingsruimte (EUR)",
      "2.500,00 2.400,00",
      "Geboekt op Naam / Omschrijving Type Bedrag (EUR)",
      txn("05-05-2026", "AFLOSSING", "Incasso", "+50,00"),
      card,
      txn("06-05-2026", "SHOP", "Betaling", "-12,34"),
      "Transactiedatum: 05-05-2026",
      card,
      "Pagina 1 van 1",
      "A-PAYPS02",
    ],
  ];
}

function ok(pages: StatementPages) {
  const r = parseStatementPages("test.pdf", pages);
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  return r.ok ? r.statement : (null as never);
}

test("newer layout: header, rows and every transaction accounted for", () => {
  // bij = 5,00 + 2,00 = 7,00 ; af = 10,00 + 20,10 + 4,00 + 8,00 = 42,10
  const s = ok(newer());
  assert.equal(s.layoutId, "ing-creditcard");
  assert.equal(s.contractNumber, "123456789012");
  assert.equal(s.linkedIban, "NL00INGB0000000001");
  assert.equal(s.periodStart, "2026-11-04");
  assert.equal(s.periodEnd, "2026-12-03");
  assert.equal(s.rows.length, 6);
  assert.equal(s.rejected.length, 0);
  assert.equal(s.totals.status, "match");
  assert.equal(s.blockedReason, null);
});

test("the period line and repeated page headers are not transactions", () => {
  const s = ok(newer());
  assert.equal(s.rows.filter((r) => /t\/m/.test(r.recipient ?? "")).length, 0);
  assert.equal(s.rows.length + s.rejected.length, 6);
});

test("older layout: no totals, still parsed; linked IBAN from Rekeningnummer", () => {
  const s = ok(older());
  assert.equal(s.rows.length, 2);
  assert.equal(s.totals.status, "absent");
  assert.equal(s.linkedIban, "NL00INGB0000000001");
  assert.equal(s.contractNumber, "123456789012");
});

test("occurred_at is the Transactiedatum when present, else the booking date", () => {
  const s = ok(newer());
  const byName = (n: string) => s.rows.find((r) => r.recipient === n)!;
  assert.equal(byName("SHOP").date.slice(0, 10), "2026-11-05");
  assert.equal(byName("AFLOSSING").date.slice(0, 10), "2026-11-05"); // no Transactiedatum: booking date
  assert.match(byName("KAARTBIJDRAGE").rawDescription!, /Geboekt op: 10-11-2026/);
});

test("signs, descriptions with * . and spaces, types", () => {
  const s = ok(newer());
  const amounts = Object.fromEntries(s.rows.map((r) => [r.recipient, r.amount]));
  assert.equal(amounts["SHOP"], -10);
  assert.equal(amounts["CORRECTIE Tenerife"], 2);
  assert.equal(amounts["KAARTBIJDRAGE"], -8);
  assert.equal(amounts["AFLOSSING"], 5);
});

test("foreign amount, rate and surcharge are stored in the raw description", () => {
  const s = ok(newer());
  const row = s.rows.find((r) => r.recipient === "FOREIGN STORE.COM LONDON")!;
  assert.match(row.rawDescription!, /Bedrag: 22,00 USD/);
  assert.match(row.rawDescription!, /Koers: 0,91458/);
  assert.match(row.rawDescription!, /Koersopslag \(EUR\): 0,10/);
  assert.equal(row.amount, -20.1);
});

test("foreign lines get the amount and rate as note; domestic lines stay empty", () => {
  const s = ok(newer());
  assert.equal(s.rows.find((r) => r.recipient === "FOREIGN STORE.COM LONDON")!.description, "22,00 USD · koers 0,91458");
  assert.equal(s.rows.find((r) => r.recipient === "COFFEE")!.description, null);
  assert.equal(s.rows.find((r) => r.recipient === "AFLOSSING")!.description, null);
});

test("a reference in the name is cleaned; the original stays in the note and the duplicate identity is unchanged", () => {
  const s = ok(newer());
  const row = s.rows.find((r) => r.recipient === "SHOP")!;
  assert.equal(row.originalRecipient, "SHOP *ONLINE 12345");
  assert.equal(row.description, "SHOP *ONLINE 12345");
  assert.match(row.bankReference!, /name=shop \*online 12345\|/);
});

test("re-import: a row stored before cleaning, one stored after, both match the new file", () => {
  const s = ok(newer());
  const row = s.rows.find((r) => r.recipient === "SHOP")!;
  const entry = (recipient: string): ExistingEntry => ({
    occurredAt: row.date,
    hasPreciseTime: row.hasPreciseTime,
    amount: row.amount,
    recipient,
    counterpartyIban: null,
    bankReference: row.bankReference,
  });
  assert.deepEqual(markDuplicates([row], [entry("SHOP *ONLINE 12345")]), [true]);
  assert.deepEqual(markDuplicates([row], [entry("SHOP")]), [true]);
});

test("AFLOSSING Incasso carries the linked IBAN; Correctie is NOT assumed to be a transfer", () => {
  const s = ok(newer());
  assert.equal(s.rows.find((r) => r.recipient === "AFLOSSING")!.counterpartyIban, "NL00INGB0000000001");
  assert.equal(s.rows.find((r) => r.recipient === "CORRECTIE Tenerife")!.counterpartyIban, null);
  assert.equal(s.rows.filter((r) => r.counterpartyIban).length, 1);
});

test("totals mismatch blocks the whole file and shows both sets of numbers", () => {
  const r = parseStatementPages("bad.pdf", newer({ totals: ["7,00", "99,99"] }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const s = r.statement;
  assert.equal(s.totals.status, "mismatch");
  assert.equal(s.rows.length, 0);
  assert.equal(s.rejected.length, 6);
  assert.match(s.blockedReason!, /99,99/);
  assert.match(s.blockedReason!, /42,10/);
  assert.match(s.rejected[0].reason, /blocked/);
});

test("an unrecognised line inside the table is reported, never dropped", () => {
  // Without totals the file isn't blocked: only the spoiled transaction is rejected.
  const s = ok(newer({ totals: null, extraLine: "SOMETHING UNEXPECTED HERE" }));
  assert.equal(s.rejected.length, 1);
  assert.match(s.rejected[0].reason, /unrecognised line "SOMETHING UNEXPECTED HERE"/);
  assert.equal(s.rows.length + s.rejected.length, 6);
});

test("with totals, a spoiled transaction makes the totals fail and blocks the file", () => {
  const s = ok(newer({ extraLine: "SOMETHING UNEXPECTED HERE" }));
  assert.equal(s.totals.status, "mismatch");
  assert.equal(s.rows.length, 0);
  assert.equal(s.rejected.length, 6);
  assert.ok(s.rejected.some((r) => /unrecognised line/.test(r.reason)));
});

test("a statement with an invalid date rejects that row with a reason", () => {
  const pages = newer({ totals: null });
  pages[1][4] = txn("31-02-2026", "COFFEE", "Betaling", "-4,00");
  const s = ok(pages);
  assert.equal(s.rejected.length, 1);
  assert.match(s.rejected[0].reason, /booking date "31-02-2026"/);
  assert.equal(s.rows.length + s.rejected.length, 6);
});

test("unsupported layouts import nothing and say so", () => {
  const r = parseStatementPages("other.pdf", [["Account statement", "Some other bank", "01-01-2026 Coffee -3,00"]]);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.kind, "unsupported");
    assert.equal(r.error, "This PDF layout isn't supported yet.");
  }
});

test("a header that can't be read is an error, not a guess", () => {
  const pages = newer();
  pages[0] = pages[0].filter((l) => !/^Gekoppelde|^NL00/.test(l));
  const r = parseStatementPages("x.pdf", pages);
  assert.equal(r.ok, false);
});

// ---- Duplicates -------------------------------------------------------

const stored = (rows: ReturnType<typeof ok>["rows"]): ExistingEntry[] =>
  rows.map((r) => ({
    occurredAt: r.date.replace(".000Z", "+00:00"),
    hasPreciseTime: false,
    amount: r.amount,
    recipient: r.recipient,
    counterpartyIban: r.counterpartyIban,
    bankReference: r.bankReference,
  }));

function withIdentical(): ReturnType<typeof ok> {
  const pages = newer({ totals: null });
  // four identical charges on one day (same booking date, name, amount)
  const same = [txn("12-11-2026", "SAME SHOP SAN FRANCISCO", "Betaling", "-6,05"), "Transactiedatum: 12-11-2026", card];
  pages[1].splice(4, 0, ...same, ...same, ...same, ...same);
  return ok(pages);
}

test("identical rows on one day all import, and a re-import reports 0 new", () => {
  const s = withIdentical();
  assert.equal(s.rows.filter((r) => r.recipient === "SAME SHOP SAN FRANCISCO").length, 4);
  const empty = markDuplicates(s.rows, []);
  assert.equal(empty.filter(Boolean).length, 0, "nothing stored: every row is new");
  const again = markDuplicates(s.rows, stored(s.rows));
  assert.equal(again.filter((d) => !d).length, 0, "all stored: 0 new");
});

test("count-based: 4 identical in the file, 3 stored -> exactly 1 new", () => {
  const s = withIdentical();
  const same = s.rows.filter((r) => r.recipient === "SAME SHOP SAN FRANCISCO");
  const others = s.rows.filter((r) => r.recipient !== "SAME SHOP SAN FRANCISCO");
  const result = markDuplicates(s.rows, stored([...others, ...same.slice(0, 3)]));
  assert.equal(result.filter((d) => !d).length, 1);
});

test("identity includes booking date, type and foreign amount (no fallback match)", () => {
  const s = ok(newer({ totals: null }));
  const base = s.rows.find((r) => r.recipient === "COFFEE")!;
  const variants = [
    { ...base, bankReference: base.bankReference!.replace("booked=2026-11-08", "booked=2026-11-09") },
    { ...base, bankReference: base.bankReference!.replace("type=Betaling", "type=Correctie") },
    { ...base, bankReference: base.bankReference + "9" },
  ];
  for (const v of variants) {
    assert.equal(markDuplicates([v], stored([base]))[0], false, "different identity is a new row");
  }
  assert.equal(markDuplicates([base], stored([base]))[0], true);
});

test("invariant: parsed = new + already imported + rejected for statements", () => {
  const s = parseStatementPages("t.pdf", newer({ extraLine: "WEIRD" }));
  assert.equal(s.ok, true);
  if (!s.ok) return;
  const { rows, rejected } = s.statement;
  const dup = markDuplicates(rows, stored(rows.slice(0, 2)));
  const t = tallyRows(rows.length + rejected.length, dup, rejected.length);
  assert.ok(t.balanced);
  assert.equal(t.newCount + t.alreadyImportedCount + t.rejectedCount, t.total);
});

// ---- Accounts ---------------------------------------------------------

test("accounts are matched by contract number, spaces ignored", () => {
  const accounts = [
    { id: "a", contractNumber: null },
    { id: "b", contractNumber: "123456789012" },
  ];
  assert.equal(findAccountByContract(accounts, "1234 5678 9012")?.id, "b");
  assert.equal(findAccountByContract(accounts, "9999 9999 9999"), null);
  assert.equal(normalizeContractNumber("1234 5678 9012"), "123456789012");
});

test("decidePdfAccount: the selected account is used, never silently switched", () => {
  const card = { id: "card", contractNumber: "1234 5678" };
  const blank = { id: "blank", contractNumber: null };
  const other = { id: "other", contractNumber: "9999" };
  const all = [card, blank, other];

  assert.deepEqual(decidePdfAccount(card, all, "12345678"), { kind: "use" });
  assert.deepEqual(decidePdfAccount(blank, all, "5555"), { kind: "save" });
  assert.deepEqual(decidePdfAccount(blank, all, "9999"), { kind: "other-account", match: other });
  assert.deepEqual(decidePdfAccount(card, all, "9999"), { kind: "mismatch", selectedContract: "1234 5678", match: other });
  assert.deepEqual(decidePdfAccount(card, all, "4444"), { kind: "mismatch", selectedContract: "1234 5678", match: null });
  assert.deepEqual(decidePdfAccount(null, all, "9999"), { kind: "ask", match: other });
});
