import type { RejectedRow } from "@/lib/import-matching";
import { ingCreditcardLayout } from "./layouts/ing-creditcard";
import type { ParsedStatement, PdfFileOutcome, PdfLayout, StatementPages } from "./types";

export * from "./types";

// One module per statement layout, tried in order. A PDF is only ever parsed
// by a layout whose detector recognises its text; if none does, nothing is
// imported — there is no fallback guess.
export const PDF_LAYOUTS: PdfLayout[] = [ingCreditcardLayout];

const fmt = (n: number) => n.toFixed(2).replace(".", ",");

// A statement whose rows don't add up to the totals it prints is blocked as
// a whole: its rows are listed as rejected with both sets of numbers.
function blockOnMismatch(statement: ParsedStatement): ParsedStatement {
  if (statement.totals.status !== "mismatch") return statement;
  const t = statement.totals;
  const reason = `Totals don't match: the statement says ${fmt(t.expectedIn)} in / ${fmt(t.expectedOut)} out, but the rows add up to ${fmt(t.actualIn)} in / ${fmt(t.actualOut)} out. This file is blocked.`;
  const asRejected: RejectedRow[] = statement.rows.map((r, i) => ({
    rowNumber: statement.rejected.length + i + 1,
    reason,
    date: r.date.slice(0, 10),
    amount: r.amount.toFixed(2),
    recipient: r.recipient ?? "",
  }));
  return { ...statement, rows: [], rejected: [...statement.rejected, ...asRejected], blockedReason: reason };
}

export function parseStatementPages(fileName: string, pages: StatementPages): PdfFileOutcome {
  const layout = PDF_LAYOUTS.find((l) => l.detect(pages));
  if (!layout) {
    return { ok: false, fileName, kind: "unsupported", error: "This PDF layout isn't supported yet." };
  }
  const result = layout.parse(pages);
  if (!result.ok) return { ok: false, fileName, kind: "unreadable", error: result.error };
  return { ok: true, fileName, statement: blockOnMismatch(result.statement) };
}

export function normalizeContractNumber(value: string): string {
  return value.replace(/\D/g, "");
}

export function findAccountByContract<T extends { id: string; contractNumber: string | null }>(
  accounts: T[],
  contractNumber: string,
): T | null {
  const wanted = normalizeContractNumber(contractNumber);
  return accounts.find((a) => a.contractNumber && normalizeContractNumber(a.contractNumber) === wanted) ?? null;
}

export type PdfAccountDecision<T> =
  // The selected account already carries this contract number.
  | { kind: "use" }
  // The selected account has no contract number yet: save this one on it.
  | { kind: "save" }
  // The selected account has none, but another account has this contract:
  // import into the selected one, offer a one-click switch, save nothing.
  | { kind: "other-account"; match: T }
  // The selected account is linked to a different contract: warn, and let
  // the user confirm or go back. `match` is the account that has it, if any.
  | { kind: "mismatch"; selectedContract: string; match: T | null }
  // No account was selected at all: ask (once).
  | { kind: "ask"; match: T | null };

// The account chosen at the start of an import is the account for every file
// in it. The statement's contract number never silently picks another one.
export function decidePdfAccount<T extends { id: string; contractNumber: string | null }>(
  selected: T | null,
  accounts: T[],
  contractNumber: string,
): PdfAccountDecision<T> {
  const match = findAccountByContract(accounts, contractNumber);
  if (!selected) return { kind: "ask", match };
  const wanted = normalizeContractNumber(contractNumber);
  if (selected.contractNumber) {
    return normalizeContractNumber(selected.contractNumber) === wanted
      ? { kind: "use" }
      : { kind: "mismatch", selectedContract: selected.contractNumber, match: match && match.id !== selected.id ? match : null };
  }
  if (match && match.id !== selected.id) return { kind: "other-account", match };
  return { kind: "save" };
}
