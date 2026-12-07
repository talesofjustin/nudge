import type { ImportRow, RejectedRow } from "@/lib/import-matching";

// Text of a statement PDF: one array of lines per page, in reading order
// (top to bottom, left to right). Layouts parse this and nothing else, so
// they can be tested with plain synthetic text.
export type StatementPages = string[][];

export type TotalsCheck =
  | { status: "absent" }
  | { status: "match"; totalIn: number; totalOut: number }
  | {
      status: "mismatch";
      expectedIn: number;
      expectedOut: number;
      actualIn: number;
      actualOut: number;
    };

export type ParsedStatement = {
  layoutId: string;
  layoutName: string;
  // Digits only, e.g. "123456789012".
  contractNumber: string;
  // The user's linked current account, normalized (no spaces, upper case).
  linkedIban: string;
  // "YYYY-MM-DD"
  periodStart: string;
  periodEnd: string;
  rows: ImportRow[];
  rejected: RejectedRow[];
  totals: TotalsCheck;
  // Set when the whole file must not be imported (e.g. totals don't match);
  // its rows are then listed as rejected with this reason.
  blockedReason: string | null;
};

export type LayoutParseResult = { ok: true; statement: ParsedStatement } | { ok: false; error: string };

// One module per layout. `detect` looks at the text only and must be strict:
// a PDF that isn't clearly this layout is not this layout.
export type PdfLayout = {
  id: string;
  name: string;
  detect: (pages: StatementPages) => boolean;
  parse: (pages: StatementPages) => LayoutParseResult;
};

export type PdfFileOutcome =
  | { ok: true; fileName: string; statement: ParsedStatement }
  | { ok: false; fileName: string; kind: "unsupported" | "no-text" | "unreadable" | "invalid"; error: string };
