// Date parsing for imports. The ONLY place file dates are interpreted, so a
// CSV import and a PDF import cannot disagree about what "05-11-2026" is.
//
// Two rules shape everything here:
//  1. The JavaScript Date *string* parser is never used. It guesses
//     (silently reading "05-11-2026" as May 11th, rejecting "24-11-2026"),
//     which is exactly how rows used to be lost. Calendar checks use
//     Date.UTC on numbers we extracted ourselves.
//  2. The format is decided per FILE, from the whole column, never per cell
//     — a cell like "05-11-2026" is only meaningful next to its neighbours.

export type DateCandidate = {
  pattern: string;
  // Candidates that read the same fields in the same order with the same
  // separator ("DD-MM-YYYY" / "D-M-YYYY") are one reading; the first listed
  // (the stricter) wins when both fit.
  reading: string;
};

export const DATE_FORMAT_CANDIDATES: DateCandidate[] = [
  { pattern: "DD-MM-YYYY", reading: "dmy-" },
  { pattern: "DD/MM/YYYY", reading: "dmy/" },
  { pattern: "DD.MM.YYYY", reading: "dmy." },
  { pattern: "MM/DD/YYYY", reading: "mdy/" },
  { pattern: "YYYY-MM-DD", reading: "ymd-" },
  { pattern: "YYYY/MM/DD", reading: "ymd/" },
  { pattern: "YYYYMMDD", reading: "ymd" },
  { pattern: "DD-MM-YY", reading: "dmy2-" },
  { pattern: "D-M-YYYY", reading: "dmy-" },
];

type FieldName = "year4" | "year2" | "month" | "day" | "hour" | "minute" | "second";

type Compiled = { regex: RegExp; fields: FieldName[] } | { error: string };

const TOKENS: { token: string; source: string; field: FieldName }[] = [
  { token: "YYYY", source: "(\\d{4})", field: "year4" },
  { token: "YY", source: "(\\d{2})", field: "year2" },
  { token: "DD", source: "(\\d{2})", field: "day" },
  { token: "MM", source: "(\\d{2})", field: "month" },
  { token: "HH", source: "(\\d{2})", field: "hour" },
  { token: "mm", source: "(\\d{2})", field: "minute" },
  { token: "ss", source: "(\\d{2})", field: "second" },
  { token: "D", source: "(\\d{1,2})", field: "day" },
  { token: "M", source: "(\\d{1,2})", field: "month" },
];

// Optional time part for formats that don't spell one out: "HH:mm",
// "HH:mm:ss", optional fraction, ISO "T" separator and trailing "Z".
const OPTIONAL_TIME = "(?:(?:T|\\s+)(\\d{2}):(\\d{2})(?::(\\d{2}))?(?:\\.\\d{1,9})?Z?)?";

const escapeLiteral = (c: string) => c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

const compileCache = new Map<string, Compiled>();

function compile(pattern: string): Compiled {
  const cached = compileCache.get(pattern);
  if (cached) return cached;

  let source = "";
  const fields: FieldName[] = [];
  let i = 0;
  while (i < pattern.length) {
    const hit = TOKENS.find((t) => pattern.startsWith(t.token, i));
    if (hit) {
      source += hit.source;
      fields.push(hit.field);
      i += hit.token.length;
    } else {
      source += escapeLiteral(pattern[i]);
      i += 1;
    }
  }

  const count = (f: FieldName) => fields.filter((x) => x === f).length;
  const years = count("year4") + count("year2");
  let result: Compiled;
  if (years !== 1 || count("month") !== 1 || count("day") !== 1) {
    result = { error: "The pattern needs exactly one day, one month and one year (for example DD-MM-YYYY)." };
  } else if (count("hour") > 1 || count("minute") > 1 || count("second") > 1) {
    result = { error: "The pattern repeats a time part." };
  } else if ((count("minute") > 0 || count("second") > 0) && count("hour") === 0) {
    result = { error: "A time in the pattern needs HH (for example HH:mm)." };
  } else {
    if (count("hour") === 0) {
      source += OPTIONAL_TIME;
      fields.push("hour", "minute", "second");
    }
    result = { regex: new RegExp(`^\\s*${source}\\s*$`), fields };
  }
  compileCache.set(pattern, result);
  return result;
}

// Null when the pattern is usable, otherwise a message for the user.
export function validateDatePattern(pattern: string): string | null {
  if (!pattern.trim()) return "Enter a pattern, for example DD-MM-YYYY.";
  const compiled = compile(pattern);
  return "error" in compiled ? compiled.error : null;
}

export type DateParse =
  | {
      ok: true;
      year: number;
      month: number;
      day: number;
      // "HH:mm:ss" when the cell carried a time, otherwise null.
      time: string | null;
      // UTC ISO string: midnight, or the cell's own time.
      iso: string;
    }
  | { ok: false; reason: "empty" | "format" | "calendar" };

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

function isRealDate(year: number, month: number, day: number): boolean {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

// Parses one cell under one pattern; never guesses another reading.
export function parseDateCell(raw: string | null | undefined, pattern: string): DateParse {
  const value = raw?.trim();
  if (!value) return { ok: false, reason: "empty" };
  const compiled = compile(pattern);
  if ("error" in compiled) return { ok: false, reason: "format" };

  const match = value.match(compiled.regex);
  if (!match) return { ok: false, reason: "format" };

  const got: Partial<Record<FieldName, number>> = {};
  compiled.fields.forEach((f, idx) => {
    const text = match[idx + 1];
    if (text !== undefined) got[f] = Number(text);
  });

  const year = got.year4 ?? (got.year2 !== undefined ? (got.year2 < 70 ? 2000 : 1900) + got.year2 : NaN);
  const month = got.month!;
  const day = got.day!;
  if (!isRealDate(year, month, day)) return { ok: false, reason: "calendar" };

  let time: string | null = null;
  if (got.hour !== undefined) {
    const h = got.hour;
    const m = got.minute ?? 0;
    const s = got.second ?? 0;
    if (h > 23 || m > 59 || s > 59) return { ok: false, reason: "calendar" };
    time = `${pad(h)}:${pad(m)}:${pad(s)}`;
  }

  return {
    ok: true,
    year,
    month,
    day,
    time,
    iso: `${pad(year, 4)}-${pad(month)}-${pad(day)}T${time ?? "00:00:00"}.000Z`,
  };
}

// Used for a "Datum/Tijd: 01-06-2026 12:00:00" field inside a description.
export function extractTimeOfDay(text: string | null | undefined): string | null {
  const parsed = parseDateCell(text, "DD-MM-YYYY HH:mm:ss");
  return parsed.ok ? parsed.time : null;
}

export type DateColumnCheck = {
  total: number;
  matched: number;
  failures: { index: number; value: string; reason: "format" | "calendar" }[];
};

// How many of the (non-empty) values a pattern reads. `index` is the
// position among the values passed in.
export function checkDateColumn(values: (string | undefined)[], pattern: string): DateColumnCheck {
  const failures: DateColumnCheck["failures"] = [];
  let total = 0;
  values.forEach((raw, index) => {
    const value = raw?.trim();
    if (!value) return;
    total++;
    const parsed = parseDateCell(value, pattern);
    if (!parsed.ok && parsed.reason !== "empty") failures.push({ index, value, reason: parsed.reason });
  });
  return { total, matched: total - failures.length, failures };
}

export type DateDetection =
  | { status: "empty" }
  | { status: "detected"; pattern: string; basis: "unique" | "order" }
  // More than one reading survives and file order doesn't settle it: the
  // user must choose. `example` is a value that reads differently.
  | { status: "ambiguous"; candidates: string[]; example: string | null }
  // No standard format reads every date. `bestFit` is the closest, offered
  // as a starting point only.
  | { status: "none"; bestFit: { pattern: string; matched: number; total: number } | null };

function timestamp(p: Extract<DateParse, { ok: true }>): number {
  const d = new Date(0);
  d.setUTCFullYear(p.year, p.month - 1, p.day);
  const [h, m, s] = (p.time ?? "00:00:00").split(":").map(Number);
  return d.getTime() + ((h * 60 + m) * 60 + s) * 1000;
}

function isMonotonic(seq: number[]): boolean {
  let up = true;
  let down = true;
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] < seq[i - 1]) up = false;
    if (seq[i] > seq[i - 1]) down = false;
  }
  return up || down;
}

export function detectDateFormat(values: (string | undefined)[]): DateDetection {
  const present = values.map((v) => v?.trim() ?? "").filter(Boolean);
  if (present.length === 0) return { status: "empty" };

  // Keep only readings under which EVERY value is a valid calendar date.
  const seen = new Set<string>();
  const survivors: { pattern: string; sequence: number[] }[] = [];
  let bestFit: { pattern: string; matched: number; total: number } | null = null;

  for (const candidate of DATE_FORMAT_CANDIDATES) {
    if (seen.has(candidate.reading)) continue;
    const parsed = present.map((v) => parseDateCell(v, candidate.pattern));
    const matched = parsed.filter((p) => p.ok).length;
    if (matched === present.length) {
      seen.add(candidate.reading);
      survivors.push({
        pattern: candidate.pattern,
        sequence: parsed.map((p) => timestamp(p as Extract<DateParse, { ok: true }>)),
      });
    } else if (!bestFit || matched > bestFit.matched) {
      bestFit = matched > 0 ? { pattern: candidate.pattern, matched, total: present.length } : bestFit;
    }
  }

  if (survivors.length === 0) return { status: "none", bestFit };

  // Readings that give every value the same date are one reading for this
  // file (e.g. every row is 05-05-… under both DD/MM and MM/DD).
  const distinct: typeof survivors = [];
  for (const s of survivors) {
    if (!distinct.some((d) => d.sequence.every((t, i) => t === s.sequence[i]))) distinct.push(s);
  }
  if (distinct.length === 1) return { status: "detected", pattern: distinct[0].pattern, basis: "unique" };

  // Bank exports are sorted by date: prefer the reading that keeps the file
  // in order (ascending or descending).
  const ordered = distinct.filter((s) => isMonotonic(s.sequence));
  if (ordered.length === 1) return { status: "detected", pattern: ordered[0].pattern, basis: "order" };

  const contenders = ordered.length > 1 ? ordered : distinct;
  const exampleAt = contenders[0].sequence.findIndex((t, i) => contenders.some((c) => c.sequence[i] !== t));
  return {
    status: "ambiguous",
    candidates: contenders.map((c) => c.pattern),
    example: exampleAt >= 0 ? present[exampleAt] : null,
  };
}

// "2026-11-24T00:00:00.000Z" -> "24-11-2026"
export function formatIsoDateDmy(iso: string): string {
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
}

export type DateRangeSummary = {
  label: string;
  first: string;
  last: string;
  warnings: string[];
};

// Sanity line for the review step. `todayIso` is "YYYY-MM-DD".
export function summarizeDateRange(isoDates: string[], todayIso: string): DateRangeSummary | null {
  if (isoDates.length === 0) return null;
  const days = isoDates.map((d) => d.slice(0, 10)).sort();
  const first = days[0];
  const last = days[days.length - 1];

  const warnings: string[] = [];
  const future = days.filter((d) => d > todayIso);
  if (future.length > 0) {
    warnings.push(
      `${future.length} date${future.length === 1 ? " is" : "s are"} in the future (latest ${formatIsoDateDmy(future[future.length - 1])}).`,
    );
  }
  const old = days.filter((d) => d < "2000-01-01");
  if (old.length > 0) {
    warnings.push(`${old.length} date${old.length === 1 ? " is" : "s are"} before 2000 (earliest ${formatIsoDateDmy(old[0])}).`);
  }
  const spanDays = (dayNumber(last) - dayNumber(first)) / 86_400_000;
  if (spanDays > 3 * 366) {
    warnings.push(`The dates span ${(spanDays / 365.25).toFixed(1)} years.`);
  }

  return { label: `${formatIsoDateDmy(first)} to ${formatIsoDateDmy(last)}`, first, last, warnings };
}

function dayNumber(ymd: string): number {
  const d = new Date(0);
  d.setUTCFullYear(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
  return d.getTime();
}
