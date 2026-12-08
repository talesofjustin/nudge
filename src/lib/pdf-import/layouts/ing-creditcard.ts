import { normalizeIban } from "@/lib/counterparty-identity";
import type { ImportRow, RejectedRow } from "@/lib/import-matching";
import { cleanRecipientName, parseAmountCell, parseDateCell, type AmountFormat } from "@/lib/import-parsing";
import type { LayoutParseResult, ParsedStatement, PdfLayout, StatementPages, TotalsCheck } from "../types";

// ING Creditcard statements, both header variants ("Afschrift ING Creditcard
// More" with a linked account and totals, and the older "Afschrift
// Creditcard"). The transaction format is the same in both. All dates and
// amounts are read by lib/import-parsing; this file only finds the text.

const AMOUNT_FORMAT: AmountFormat = { decimal: "comma", thousands: "period" };
const DATE_FORMAT = "DD-MM-YYYY";

const TYPES = ["Betaling", "Incasso", "Ontvangst", "Correctie", "Kosten"];
// "dd-mm-yyyy <name/description> <Type> <signed amount>"; the type directly
// before the explicit +/- amount at the end of the line is what makes a line
// a transaction (the "04-11-2026 t/m 03-12-2026" period line is not one).
const TXN_LINE = new RegExp(`^(\\d{2}-\\d{2}-\\d{4})\\s+(.+?)\\s+(${TYPES.join("|")})\\s+([+-]\\d[\\d.]*,\\d{2})$`);
const PERIOD = /(\d{2}-\d{2}-\d{4})\s+t\/m\s+(\d{2}-\d{2}-\d{4})/;
const IBAN = /\b[A-Z]{2}\d{2}\s?[A-Z]{4}\s?\d{4}\s?\d{4}\s?\d{2}\b/;
const CONTRACT = /\b\d{4}\s\d{4}\s\d{4}\b/;
const AMOUNT_TOKEN = /\d[\d.]*,\d{2}/g;

// Lines that carry no transaction data on any page.
const IGNORED: RegExp[] = [
  /^Pagina\s+\d+\s+van\s+\d+$/i,
  /A-PAYPS\d+/i,
  /depositogarantiestelsel/i,
  /ING Bank N\.V\./i,
  /This ING message is only archived, not sent\./i,
  /^Op \d{2}-\d{2}-\d{4} schrijven wij .* af\b/i,
  /^Geboekt op\b/i,
];

type Block = {
  seq: number;
  booking: string;
  name: string;
  type: string;
  amount: string;
  transactionDate: string | null;
  foreign: { amount: string; currency: string } | null;
  rate: string | null;
  surcharge: { amount: string; currency: string } | null;
  problems: string[];
};

function rejectedFrom(block: Block, reason: string): RejectedRow {
  return { rowNumber: block.seq, reason, date: block.booking, amount: block.amount, recipient: block.name };
}

function toRow(block: Block, linkedIban: string): ImportRow | RejectedRow {
  const problems = [...block.problems];
  const booking = parseDateCell(block.booking, DATE_FORMAT);
  if (!booking.ok) problems.push(`booking date "${block.booking}" isn't a real date`);
  const amount = parseAmountCell(block.amount, AMOUNT_FORMAT);
  if (!amount.ok) problems.push(`amount "${block.amount}" couldn't be read`);

  let occurred = booking;
  if (block.transactionDate) {
    const t = parseDateCell(block.transactionDate, DATE_FORMAT);
    if (t.ok) occurred = t;
    else problems.push(`transaction date "${block.transactionDate}" isn't a real date`);
  }

  const foreign = block.foreign ? parseAmountCell(block.foreign.amount, AMOUNT_FORMAT) : null;
  if (block.foreign && foreign && !foreign.ok) problems.push(`foreign amount "${block.foreign.amount}" couldn't be read`);
  const rate = block.rate ? parseAmountCell(block.rate, AMOUNT_FORMAT) : null;
  if (block.rate && rate && !rate.ok) problems.push(`rate "${block.rate}" couldn't be read`);
  const surcharge = block.surcharge ? parseAmountCell(block.surcharge.amount, AMOUNT_FORMAT) : null;
  if (block.surcharge && surcharge && !surcharge.ok) problems.push(`surcharge "${block.surcharge.amount}" couldn't be read`);

  if (problems.length > 0 || !booking.ok || !amount.ok || !occurred.ok) {
    return rejectedFrom(block, problems.join("; ") || "unreadable");
  }

  const foreignText = block.foreign && foreign?.ok ? `${foreign.value}${block.foreign.currency}` : "";
  const bookingYmd = booking.iso.slice(0, 10);

  const details = [`Geboekt op: ${block.booking}`, `Type: ${block.type}`];
  if (block.foreign) details.push(`Bedrag: ${block.foreign.amount} ${block.foreign.currency}`);
  if (block.rate) details.push(`Koers: ${block.rate}`);
  if (block.surcharge) details.push(`Koersopslag (${block.surcharge.currency}): ${block.surcharge.amount}`);

  // The monthly repayment keeps its name; everything else gets the clean one.
  const recipient = cleanRecipientName(block.name);
  const noteParts: string[] = [];
  if (recipient !== block.name) noteParts.push(block.name);
  if (block.foreign) noteParts.push(`${block.foreign.amount} ${block.foreign.currency}${block.rate ? ` · koers ${block.rate}` : ""}`);

  const isRepayment = block.name.trim().toUpperCase() === "AFLOSSING" && block.type === "Incasso";

  return {
    date: occurred.iso,
    amount: amount.value,
    recipient,
    originalRecipient: recipient !== block.name ? block.name : null,
    // The statement has no separate description: the "Naam / Omschrijving"
    // column is the merchant, often with a reference number and city. The
    // recipient is the clean name; the full original text stays in the note,
    // together with the foreign amount and rate when there are any.
    description: noteParts.length > 0 ? noteParts.join(" · ") : null,
    // The monthly repayment comes from the linked current account; carrying
    // its IBAN lets the own-account logic treat it as a transfer.
    counterpartyIban: isRepayment ? linkedIban : null,
    hasPreciseTime: false,
    recurringReference: null,
    // No bank id exists on these statements, so identity is composed of the
    // fields that separate one line from another and compared exactly.
    bankReference: `ingcc|booked=${bookingYmd}|type=${block.type}|name=${block.name.trim().toLowerCase()}|foreign=${foreignText}`,
    referenceIsIdentity: true,
    rawDescription: details.join(" | "),
  };
}

function parseHeader(pages: StatementPages):
  | { ok: true; contract: string; iban: string; start: string; end: string; totals: { bij: number; af: number } | null }
  | { ok: false; error: string } {
  const lines = pages.flat().map((l) => l.trim());
  const first = pages[0] ?? [];

  const periodMatch = first.map((l) => l.match(PERIOD)).find(Boolean);
  const start = periodMatch ? parseDateCell(periodMatch[1], DATE_FORMAT) : null;
  const end = periodMatch ? parseDateCell(periodMatch[2], DATE_FORMAT) : null;
  if (!start?.ok || !end?.ok) return { ok: false, error: "The statement period (Periode … t/m …) could not be read." };

  const labelAt = lines.findIndex((l) => /Overeenkomstnummer/.test(l));
  const contractMatch = labelAt >= 0 ? lines.slice(labelAt, labelAt + 3).map((l) => l.match(CONTRACT)).find(Boolean) : null;
  if (!contractMatch) return { ok: false, error: "The contract number (Overeenkomstnummer) could not be read." };

  // The linked current account sits under "Gekoppelde betaalrekening"
  // (newer layout) or "Rekeningnummer" (older); never taken from anywhere else.
  const ibanLabelAt = lines.findIndex((l) => /Gekoppelde betaalrekening|Rekeningnummer/.test(l));
  const ibanMatch = ibanLabelAt >= 0 ? lines.slice(ibanLabelAt, ibanLabelAt + 4).map((l) => l.match(IBAN)).find(Boolean) : null;
  if (!ibanMatch) return { ok: false, error: "The linked current account IBAN could not be read." };

  let totals: { bij: number; af: number } | null = null;
  const totalsAt = lines.findIndex((l) => /Totaal bij/i.test(l));
  if (totalsAt >= 0) {
    const labelLine = lines[totalsAt];
    const bijFirst = labelLine.search(/Totaal bij/i) < labelLine.search(/Totaal af/i);
    const tokens = (lines.slice(totalsAt + 1, totalsAt + 3).join(" ").match(AMOUNT_TOKEN) ?? []).slice(0, 2);
    const parsed = tokens.map((t) => parseAmountCell(t, AMOUNT_FORMAT));
    if (!/Totaal af/i.test(labelLine) || parsed.length !== 2 || parsed.some((p) => !p.ok)) {
      return { ok: false, error: "The statement totals (Totaal bij / Totaal af) could not be read." };
    }
    const [a, b] = parsed.map((p) => (p as { ok: true; value: number }).value);
    totals = bijFirst ? { bij: a, af: b } : { bij: b, af: a };
  }

  return {
    ok: true,
    contract: contractMatch[0].replace(/\D/g, ""),
    iban: normalizeIban(ibanMatch[0]),
    start: start.iso.slice(0, 10),
    end: end.iso.slice(0, 10),
    totals,
  };
}

const cents = (n: number) => Math.round(n * 100);

function parse(pages: StatementPages): LayoutParseResult {
  const header = parseHeader(pages);
  if (!header.ok) return header;

  const rows: ImportRow[] = [];
  const rejected: RejectedRow[] = [];
  let seq = 0;
  let current: Block | null = null;

  const finish = () => {
    if (!current) return;
    const result = toRow(current, header.iban);
    if ("rowNumber" in result) rejected.push(result);
    else rows.push(result);
    current = null;
  };

  for (const page of pages) {
    // Header text repeats at the top of every page; only what follows the
    // column header ("Geboekt op …") can be transaction data.
    let inTable = false;

    for (const raw of page) {
      const line = raw.trim();
      if (!line) continue;

      if (/^Geboekt op\b/i.test(line)) {
        inTable = true;
        continue;
      }
      if (IGNORED.some((re) => re.test(line))) continue;

      const txn = line.match(TXN_LINE);
      if (txn) {
        finish();
        current = {
          seq: ++seq,
          booking: txn[1],
          name: txn[2].trim(),
          type: txn[3],
          amount: txn[4],
          transactionDate: null,
          foreign: null,
          rate: null,
          surcharge: null,
          problems: [],
        };
        continue;
      }

      const block: Block | null = current;
      if (block) {
        let m: RegExpMatchArray | null;
        if ((m = line.match(/^Transactiedatum:\s*(\d{2}-\d{2}-\d{4})$/))) {
          if (block.transactionDate) block.problems.push("the transaction date appears twice");
          block.transactionDate = m[1];
          continue;
        }
        if (/^Kaartnummer:/.test(line)) continue;
        if ((m = line.match(/^Bedrag:\s*(\d[\d.]*,\d{2})\s+([A-Z]{3})$/))) {
          block.foreign = { amount: m[1], currency: m[2] };
          continue;
        }
        if ((m = line.match(/^Koers:\s*(\d[\d.]*,\d+)$/))) {
          block.rate = m[1];
          continue;
        }
        if ((m = line.match(/^Koersopslag \(([A-Z]{3})\):\s*(\d[\d.]*,\d{2})$/))) {
          block.surcharge = { amount: m[2], currency: m[1] };
          continue;
        }
      }

      if (!inTable) continue;

      // Inside the table, a line nothing recognises is reported, never
      // dropped: it either spoils the transaction it sits in or is listed
      // on its own.
      if (block) block.problems.push(`unrecognised line "${line.slice(0, 60)}"`);
      else rejected.push({ rowNumber: ++seq, reason: `Unrecognised line in the statement: "${line.slice(0, 80)}"`, date: "", amount: "", recipient: "" });
    }
  }
  finish();

  const totalIn = rows.filter((r) => r.amount > 0).reduce((s, r) => s + cents(r.amount), 0);
  const totalOut = rows.filter((r) => r.amount < 0).reduce((s, r) => s + cents(-r.amount), 0);
  let totals: TotalsCheck = { status: "absent" };
  if (header.totals) {
    const expectedIn = cents(header.totals.bij);
    const expectedOut = cents(header.totals.af);
    totals =
      expectedIn === totalIn && expectedOut === totalOut
        ? { status: "match", totalIn: totalIn / 100, totalOut: totalOut / 100 }
        : {
            status: "mismatch",
            expectedIn: expectedIn / 100,
            expectedOut: expectedOut / 100,
            actualIn: totalIn / 100,
            actualOut: totalOut / 100,
          };
  }

  const statement: ParsedStatement = {
    layoutId: "ing-creditcard",
    layoutName: "ING Creditcard",
    contractNumber: header.contract,
    linkedIban: header.iban,
    periodStart: header.start,
    periodEnd: header.end,
    rows,
    rejected,
    totals,
    blockedReason: null,
  };
  return { ok: true, statement };
}

export const ingCreditcardLayout: PdfLayout = {
  id: "ing-creditcard",
  name: "ING Creditcard",
  detect(pages) {
    const text = pages.flat().join("\n");
    return /Afschrift\s+(?:ING\s+)?Creditcard/i.test(text) && /Overeenkomstnummer/.test(text) && /^\s*Geboekt op\b/m.test(text);
  },
  parse,
};
