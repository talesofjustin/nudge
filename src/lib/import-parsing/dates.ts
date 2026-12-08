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

// A date format is either an ORDER code — "DMY", "MDY" or "YMD", the reading
// the mapping step offers — or a custom pattern ("YYYYMMDD HH:mm"). An order
// code reads 1 or 2 digit day/month (leading zeros never matter), a 4 digit
// (or 2 digit) year, any of "-", "/", "." or space between the parts, and an
// optional time of day; compact YYYYMMDD is YMD.
export type DateOrder = "DMY" | "MDY" | "YMD";

export type DateCandidate = {
  pattern: DateOrder;
  label: string;
};

export const DATE_FORMAT_CANDIDATES: DateCandidate[] = [
  { pattern: "DMY", label: "Day/Month/Year" },
  { pattern: "MDY", label: "Month/Day/Year" },
  { pattern: "YMD", label: "Year/Month/Day" },
];

// Formats saved before order codes existed. They read the same fields in the
// same order, so each maps onto the order code (which only accepts more:
// unpadded numbers and other separators).
const LEGACY_FORMATS: Record<string, DateOrder> = {
  "DD-MM-YYYY": "DMY",
  "DD/MM/YYYY": "DMY",
  "DD.MM.YYYY": "DMY",
  "D-M-YYYY": "DMY",
  "DD-MM-YY": "DMY",
  "MM/DD/YYYY": "MDY",
  "YYYY-MM-DD": "YMD",
  "YYYY/MM/DD": "YMD",
  YYYYMMDD: "YMD",
};

export function normalizeDateFormat(format: string): string {
  return LEGACY_FORMATS[format.trim()] ?? format.trim();
}

function isOrder(format: string): format is DateOrder {
  return format === "DMY" || format === "MDY" || format === "YMD";
}

// "Month/Day/Year" for an order code, the pattern itself for a custom one.
export function describeDateFormat(format: string): string {
  const f = normalizeDateFormat(format);
  return DATE_FORMAT_CANDIDATES.find((c) => c.pattern === f)?.label ?? f;
}

type FieldName = "year4" | "year2" | "month" | "day" | "hour" | "minute" | "second";

type Compiled = { regex: RegExp; fields: FieldName[] } | { error: string };

const TOKENS: { token: string; source: string; field: FieldName }[] = [
  { token: "YYYY", source: "(\\d{4})", field: "year4" },
  { token: "YY", source: "(\\d{2})", field: "year2" },
  { token: "DD", source: "(\\d{1,2})", field: "day" },
  { token: "MM", source: "(\\d{1,2})", field: "month" },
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
  if (isOrder(normalizeDateFormat(pattern))) return null;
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

// The shape of a date cell, before any role is assigned to its numbers.
type DateParts = {
  parts: [string, string, string];
  compact: boolean;
  time: { h: number; m: number; s: number } | null;
};

const TIME_TAIL = "(?:(?:T|\\s+)(\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?:[.,]\\d{1,9})?\\s*Z?)?";
const SEPARATED_DATE = new RegExp(`^\\s*(\\d{1,4})([-/. ])(\\d{1,2})\\2(\\d{1,4})${TIME_TAIL}\\s*$`);
const COMPACT_DATE = new RegExp(`^\\s*(\\d{4})(\\d{2})(\\d{2})${TIME_TAIL}\\s*$`);

function splitDate(value: string): DateParts | null {
  const sep = value.match(SEPARATED_DATE);
  const compact = sep ? null : value.match(COMPACT_DATE);
  const m = sep ?? compact;
  if (!m) return null;
  const at = sep ? 5 : 4;
  return {
    parts: sep ? [m[1], m[3], m[4]] : [m[1], m[2], m[3]],
    compact: !sep,
    time: m[at] !== undefined ? { h: Number(m[at]), m: Number(m[at + 1]), s: Number(m[at + 2] ?? 0) } : null,
  };
}

// Which of the three numbers is the day, month and year under an order.
const ROLE_POSITIONS: Record<DateOrder, { day: number; month: number; year: number }> = {
  DMY: { day: 0, month: 1, year: 2 },
  MDY: { day: 1, month: 0, year: 2 },
  YMD: { day: 2, month: 1, year: 0 },
};

const expandYear = (text: string): number | null =>
  text.length === 4 ? Number(text) : text.length === 2 ? (Number(text) < 70 ? 2000 : 1900) + Number(text) : null;

// Parses one cell under one format; never guesses another reading.
export function parseDateCell(raw: string | null | undefined, format: string): DateParse {
  const value = raw?.trim();
  if (!value) return { ok: false, reason: "empty" };
  const pattern = normalizeDateFormat(format);

  if (isOrder(pattern)) {
    const split = splitDate(value);
    if (!split || (split.compact && pattern !== "YMD")) return { ok: false, reason: "format" };
    const pos = ROLE_POSITIONS[pattern];
    const dayText = split.parts[pos.day];
    const monthText = split.parts[pos.month];
    const year = expandYear(split.parts[pos.year]);
    if (year === null || dayText.length > 2 || monthText.length > 2) return { ok: false, reason: "format" };
    return finishDate(year, Number(monthText), Number(dayText), split.time);
  }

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
  const time = got.hour !== undefined ? { h: got.hour, m: got.minute ?? 0, s: got.second ?? 0 } : null;
  return finishDate(year, got.month!, got.day!, time);
}

function finishDate(year: number, month: number, day: number, t: { h: number; m: number; s: number } | null): DateParse {
  if (!isRealDate(year, month, day)) return { ok: false, reason: "calendar" };

  let time: string | null = null;
  if (t) {
    if (t.h > 23 || t.m > 59 || t.s > 59) return { ok: false, reason: "calendar" };
    time = `${pad(t.h)}:${pad(t.m)}:${pad(t.s)}`;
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
  | {
      status: "detected";
      pattern: DateOrder;
      // "unique": the values leave one reading. "order": several fit and
      // only this one keeps the rows in date order.
      basis: "unique" | "order";
      // Why, in words ("the second number goes up to 31, so it is the day…").
      why: string;
      // A value that shows the reading off (the one with the biggest day).
      example: string | null;
    }
  // More than one reading survives and file order doesn't settle it: the
  // user must choose. `example` is a value that reads differently.
  | { status: "ambiguous"; candidates: DateOrder[]; example: string | null }
  // No order reads every date. `bestFit` is the closest, offered as a
  // starting point only.
  | { status: "none"; bestFit: { pattern: DateOrder; matched: number; total: number } | null };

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

const ORDINAL = ["first", "second", "third"];

// The evidence behind a detected order, from the numbers themselves.
function explainOrder(order: DateOrder, shapes: DateParts[], present: string[]): { why: string; example: string | null } {
  const pos = ROLE_POSITIONS[order];
  const dayValues = shapes.map((s) => Number(s.parts[pos.day]));
  const dayMax = Math.max(...dayValues);
  const yearDigits = Math.max(...shapes.map((s) => s.parts[pos.year].length));

  const clauses: string[] = [];
  if (dayMax > 12) {
    const others = [0, 1, 2].filter((p) => p !== pos.day && p !== pos.year);
    clauses.push(`the ${ORDINAL[pos.day]} number goes up to ${dayMax}, so it is the day and the ${ORDINAL[others[0]]} is the month`);
  }
  clauses.push(
    shapes.every((s) => s.compact)
      ? "eight digits in a row are year, month, day"
      : yearDigits === 4
        ? `the ${ORDINAL[pos.year]} number has four digits, so it is the year`
        : `the ${ORDINAL[pos.year]} number has two digits, so it is the year`,
  );
  const exampleAt = dayMax > 12 ? dayValues.indexOf(dayMax) : 0;
  return { why: clauses.join("; "), example: present[exampleAt] ?? null };
}

export function detectDateFormat(values: (string | undefined)[]): DateDetection {
  const present = values.map((v) => v?.trim() ?? "").filter(Boolean);
  if (present.length === 0) return { status: "empty" };

  const shapes = present.map(splitDate);
  // A two digit year first ("26-05-31") is only believable when a number
  // above 31 proves that position is the year; otherwise the year is last.
  const yearFirstProven =
    shapes.every((s) => s !== null && (s.compact || s.parts[0].length === 4)) ||
    shapes.some((s) => s !== null && !s.compact && s.parts[0].length <= 2 && Number(s.parts[0]) >= 32);

  // Keep only readings under which EVERY value is a valid calendar date.
  const survivors: { pattern: DateOrder; sequence: number[] }[] = [];
  let bestFit: { pattern: DateOrder; matched: number; total: number } | null = null;

  for (const candidate of DATE_FORMAT_CANDIDATES) {
    if (candidate.pattern === "YMD" && !yearFirstProven) continue;
    const parsed = present.map((v) => parseDateCell(v, candidate.pattern));
    const matched = parsed.filter((p) => p.ok).length;
    if (matched === present.length) {
      survivors.push({
        pattern: candidate.pattern,
        sequence: parsed.map((p) => timestamp(p as Extract<DateParse, { ok: true }>)),
      });
    } else if (matched > 0 && (!bestFit || matched > bestFit.matched)) {
      bestFit = { pattern: candidate.pattern, matched, total: present.length };
    }
  }

  if (survivors.length === 0) return { status: "none", bestFit };

  // Readings that give every value the same date are one reading for this
  // file (e.g. every row is 05-05-… under both DMY and MDY).
  const distinct: typeof survivors = [];
  for (const s of survivors) {
    if (!distinct.some((d) => d.sequence.every((t, i) => t === s.sequence[i]))) distinct.push(s);
  }

  const parts = shapes as DateParts[];
  if (distinct.length === 1) {
    const { why, example } = explainOrder(distinct[0].pattern, parts, present);
    return { status: "detected", pattern: distinct[0].pattern, basis: "unique", why, example };
  }

  // Bank exports are sorted by date: prefer the reading that keeps the file
  // in order (ascending or descending).
  const ordered = distinct.filter((s) => isMonotonic(s.sequence));
  if (ordered.length === 1) {
    const { example } = explainOrder(ordered[0].pattern, parts, present);
    const others = distinct.filter((d) => d !== ordered[0]).map((d) => describeDateFormat(d.pattern));
    return {
      status: "detected",
      pattern: ordered[0].pattern,
      basis: "order",
      why: `${[describeDateFormat(ordered[0].pattern), ...others].join(" and ")} both fit every date, and only ${describeDateFormat(ordered[0].pattern)} keeps the rows in date order`,
      example,
    };
  }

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
