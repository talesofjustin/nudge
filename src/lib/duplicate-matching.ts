// Refinements on top of the date/amount/recipient match that finds possible
// duplicates: two rows whose descriptions carry DIFFERENT distinguishing
// identifiers (a clock time, a transaction/reference id, an account or
// contract number) are different transactions, however alike they look
// otherwise. Only identifiers that both rows have are compared — a row that
// lacks one doesn't count against the match.

export type IdentifierKind = "time" | "reference" | "account number";

export type DescriptionIdentifiers = Record<IdentifierKind, string[]>;

const TIME = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])/g;
// "Transactie: W00290", "Kenmerk: …", "Referentie …"
const REFERENCE =
  /\b(?:Transactie(?:nummer|[- ]?id)?|Kenmerk|Referentie|Reference|Betalingskenmerk|Volgnummer)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,})/gi;
// Labelled account/contract numbers, plus the bare "L11179327" shape
// (one letter and eight digits) savings accounts are printed with.
const ACCOUNT_LABELLED =
  /\b(?:(?:Spaar|Betaal)?rekening(?:nummer)?|Contract(?:nummer)?|Overeenkomst(?:nummer)?|Polisnummer)\s*[:#]?\s*([A-Z0-9]{6,})/gi;
const ACCOUNT_BARE = /\b[A-Z]\d{8}\b/g;

function unique(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}

export function extractIdentifiers(text: string | null | undefined): DescriptionIdentifiers {
  const t = text ?? "";
  const times = Array.from(t.matchAll(TIME), (m) => `${m[1].padStart(2, "0")}:${m[2]}`);
  const references = Array.from(t.matchAll(REFERENCE), (m) => m[1].toUpperCase());
  const accounts = [
    ...Array.from(t.matchAll(ACCOUNT_LABELLED), (m) => m[1].toUpperCase()).filter((v) => /\d/.test(v)),
    ...Array.from(t.matchAll(ACCOUNT_BARE), (m) => m[0]),
  ];
  return { time: unique(times), reference: unique(references), "account number": unique(accounts) };
}

const KINDS: IdentifierKind[] = ["time", "reference", "account number"];

// The first identifier both rows have but with different values, or null.
export function identifierConflict(
  a: DescriptionIdentifiers,
  b: DescriptionIdentifiers,
): { kind: IdentifierKind; a: string; b: string } | null {
  for (const kind of KINDS) {
    if (a[kind].length === 0 || b[kind].length === 0) continue;
    if (a[kind].join("|") !== b[kind].join("|")) return { kind, a: a[kind].join(", "), b: b[kind].join(", ") };
  }
  return null;
}

type Describable = { rawDescription: string | null; description: string | null };

const textOf = (r: Describable) => r.rawDescription ?? r.description ?? "";

// Splits rows that share a date/amount/recipient into clusters that don't
// contradict each other: a row joins the first cluster where it conflicts
// with no member. Rows without identifiers fit anywhere. Order-stable.
export function clusterByIdentifiers<T extends Describable>(rows: T[]): T[][] {
  const clusters: { rows: T[]; ids: DescriptionIdentifiers[] }[] = [];
  for (const row of rows) {
    const ids = extractIdentifiers(textOf(row));
    const home = clusters.find((c) => c.ids.every((other) => !identifierConflict(other, ids)));
    if (home) {
      home.rows.push(row);
      home.ids.push(ids);
    } else clusters.push({ rows: [row], ids: [ids] });
  }
  return clusters.map((c) => c.rows);
}

const normalize = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

// One sentence on why these rows were grouped, for the review panel.
export function explainMatch(rows: Describable[], matchedOn: "date-time" | "date-only"): string {
  const base = matchedOn === "date-time" ? "Matched on date, time, amount and recipient" : "Matched on date, amount and recipient";
  const texts = rows.map((r) => normalize(textOf(r)));

  if (texts.every((t) => t === "")) return `${base}; none of them has a description to compare`;
  if (texts.every((t) => t === texts[0])) return `${base}; descriptions are identical`;

  const ids = rows.map((r) => extractIdentifiers(textOf(r)));
  const shared = KINDS.filter((k) => ids.every((i) => i[k].length > 0)).map((k) => `${k} (${ids[0][k].join(", ")})`);
  if (shared.length > 0) return `${base}; descriptions differ in wording but share the same ${shared.join(" and ")}`;
  return `${base}; descriptions differ, but contain no time, reference or account number that tells them apart`;
}
