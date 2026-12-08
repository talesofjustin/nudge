import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeCsvStructure } from "./structure";
import type { SavedColumnMapping } from "@/lib/supabase/database.types";
import {
  applySign,
  checkDateColumn,
  detectAmountColumn,
  detectForeignCurrency,
  describeDateFormat,
  detectAmountFormat,
  detectDateFormat,
  extractTimeOfDay,
  guessExpenseValue,
  parseAmountCell,
  parseDateCell,
  resolveParseSettings,
  signWarning,
  summarizeDateRange,
  validateDatePattern,
  type AmountFormat,
} from "./index";

const ymd = (r: ReturnType<typeof parseDateCell>) => (r.ok ? `${r.year}-${String(r.month).padStart(2, "0")}-${String(r.day).padStart(2, "0")}` : r.reason);

// ---- Dates: one row per candidate format --------------------------------

const FORMAT_TABLE: { pattern: string; cell: string; expected: string; time?: string }[] = [
  { pattern: "DD-MM-YYYY", cell: "24-11-2026", expected: "2026-11-24" },
  { pattern: "DD/MM/YYYY", cell: "24/11/2026", expected: "2026-11-24" },
  { pattern: "DD.MM.YYYY", cell: "24.11.2026", expected: "2026-11-24" },
  { pattern: "MM/DD/YYYY", cell: "11/24/2026", expected: "2026-11-24" },
  { pattern: "YYYY-MM-DD", cell: "2026-11-24", expected: "2026-11-24" },
  { pattern: "YYYY/MM/DD", cell: "2026/11/24", expected: "2026-11-24" },
  { pattern: "YYYYMMDD", cell: "20261124", expected: "2026-11-24" },
  { pattern: "DD-MM-YY", cell: "24-11-26", expected: "2026-11-24" },
  { pattern: "D-M-YYYY", cell: "4-1-2026", expected: "2026-01-04" },
  // optional time part, optional ISO T / Z
  { pattern: "DD-MM-YYYY", cell: "24-11-2026 14:03", expected: "2026-11-24", time: "14:03:00" },
  { pattern: "DD-MM-YYYY", cell: "24-11-2026 14:03:09", expected: "2026-11-24", time: "14:03:09" },
  { pattern: "YYYY-MM-DD", cell: "2026-11-24T14:03:09Z", expected: "2026-11-24", time: "14:03:09" },
  { pattern: "YYYY-MM-DD", cell: "2026-11-24T14:03:09.000Z", expected: "2026-11-24", time: "14:03:09" },
  { pattern: "YYYYMMDD", cell: "20261124 09:15", expected: "2026-11-24", time: "09:15:00" },
];

for (const row of FORMAT_TABLE) {
  test(`parse ${row.pattern}: ${row.cell}`, () => {
    const r = parseDateCell(row.cell, row.pattern);
    assert.equal(ymd(r), row.expected);
    assert.equal(r.ok && r.time, row.time ?? null);
  });
}

test("each format is detected from a column of its own dates", () => {
  const detectable = FORMAT_TABLE.filter((r) => !r.cell.includes(":") && r.pattern !== "D-M-YYYY");
  for (const row of detectable) {
    // A second, unambiguous value (day 31 / year-first) pins the reading.
    const second = { "DD-MM-YYYY": "31-12-2026", "DD/MM/YYYY": "31/12/2026", "DD.MM.YYYY": "31.12.2026", "MM/DD/YYYY": "12/31/2026", "YYYY-MM-DD": "2026-12-31", "YYYY/MM/DD": "2026/12/31", YYYYMMDD: "20261231", "DD-MM-YY": "31-12-26" }[row.pattern]!;
    const d = detectDateFormat([row.cell, second]);
    assert.equal(d.status, "detected", row.pattern);
    assert.equal(d.status === "detected" && d.pattern, LEGACY_TO_ORDER[row.pattern], row.pattern);
  }
});

const LEGACY_TO_ORDER: Record<string, string> = {
  "DD-MM-YYYY": "DMY", "DD/MM/YYYY": "DMY", "DD.MM.YYYY": "DMY", "MM/DD/YYYY": "MDY",
  "YYYY-MM-DD": "YMD", "YYYY/MM/DD": "YMD", YYYYMMDD: "YMD", "DD-MM-YY": "DMY", "D-M-YYYY": "DMY",
};

test("single-digit day/month are read like padded ones", () => {
  const d = detectDateFormat(["4-1-2026", "24-11-2026"]);
  assert.equal(d.status === "detected" && d.pattern, "DMY");
  assert.equal(d.status === "detected" && d.basis, "unique");
});

// ---- Dates: detection by whole column ----------------------------------

test("the same cell reads differently depending on the file", () => {
  assert.equal(detectDateFormat(["05-11-2026", "24-11-2026"]).status, "detected");
  const a = detectDateFormat(["05/11/2026", "24/11/2026"]);
  const b = detectDateFormat(["05/11/2026", "11/24/2026"]);
  assert.equal(a.status === "detected" && a.pattern, "DMY");
  assert.equal(b.status === "detected" && b.pattern, "MDY");
});

test("ambiguous: every day is 12 or lower and order doesn't settle it", () => {
  const d = detectDateFormat(["03/04/2026", "05/04/2026", "07/05/2026"]);
  assert.equal(d.status, "ambiguous");
  assert.deepEqual(d.status === "ambiguous" && d.candidates, ["DMY", "MDY"]);
});

test("monotonic order disambiguates (ascending)", () => {
  const dmy = detectDateFormat(["05/01/2026", "10/01/2026", "02/02/2026"]);
  assert.ok(dmy.status === "detected" && dmy.pattern === "DMY" && dmy.basis === "order");
  const mdy = detectDateFormat(["01/05/2026", "01/10/2026", "02/02/2026"]);
  assert.ok(mdy.status === "detected" && mdy.pattern === "MDY" && mdy.basis === "order");
});

test("monotonic order disambiguates (descending)", () => {
  const dmy = detectDateFormat(["02/02/2026", "10/01/2026", "05/01/2026"]);
  assert.ok(dmy.status === "detected" && dmy.pattern === "DMY" && dmy.basis === "order");
  const mdy = detectDateFormat(["02/02/2026", "01/10/2026", "01/05/2026"]);
  assert.ok(mdy.status === "detected" && mdy.pattern === "MDY" && mdy.basis === "order");
});

test("a single or repeated ambiguous date is not guessed", () => {
  assert.equal(detectDateFormat(["05/11/2026"]).status, "ambiguous");
  assert.equal(detectDateFormat(["05/11/2026", "05/11/2026"]).status, "ambiguous");
});

test("readings that give every value the same date are one reading", () => {
  assert.equal(detectDateFormat(["05/05/2026", "11/11/2026"]).status, "detected");
});

test("invalid calendar dates never survive (31-02 is not a date)", () => {
  assert.equal(parseDateCell("31-02-2026", "DD-MM-YYYY").ok, false);
  assert.equal(ymd(parseDateCell("31-02-2026", "DD-MM-YYYY")), "calendar");
  assert.equal(ymd(parseDateCell("29-02-2027", "DD-MM-YYYY")), "calendar");
  assert.equal(ymd(parseDateCell("29-02-2028", "DD-MM-YYYY")), "2028-02-29");
  assert.equal(ymd(parseDateCell("24-13-2026", "DD-MM-YYYY")), "calendar");
  assert.equal(ymd(parseDateCell("24-11-2026 25:00", "DD-MM-YYYY")), "calendar");
  // 31-02 in one row removes the reading for the whole file
  assert.equal(detectDateFormat(["24-11-2026", "31-02-2026"]).status, "none");
});

test("free-text dates are rejected, never handed to the JS Date parser", () => {
  for (const cell of ["Jan 5, 2026", "5 November 2026", "Nov 24 2026", "2026-11-24 garbage"]) {
    assert.equal(parseDateCell(cell, "YYYY-MM-DD").ok, false, cell);
    assert.equal(detectDateFormat([cell]).status, "none", cell);
  }
});

test("empty values are ignored by detection and rejected by parsing", () => {
  assert.equal(detectDateFormat([]).status, "empty");
  assert.equal(detectDateFormat(["", "  "]).status, "empty");
  assert.equal(detectDateFormat(["", "24-11-2026"]).status, "detected");
  assert.equal(ymd(parseDateCell("", "DD-MM-YYYY")), "empty");
});

test("none: reports the closest format as a starting point", () => {
  const d = detectDateFormat(["24-11-2026", "24-11-2026", "garbage"]);
  assert.equal(d.status, "none");
  assert.equal(d.status === "none" && d.bestFit?.pattern, "DMY");
});

test("checkDateColumn lists the rows a pattern doesn't read", () => {
  const c = checkDateColumn(["24-11-2026", "2026-11-24", "", "25-11-2026"], "DD-MM-YYYY");
  assert.equal(c.total, 3);
  assert.equal(c.matched, 2);
  assert.deepEqual(c.failures, [{ index: 1, value: "2026-11-24", reason: "format" }]);
});

// ---- Dates: custom patterns --------------------------------------------

const CUSTOM_TABLE: { pattern: string; cell: string; expected: string; time?: string }[] = [
  { pattern: "YYYYMMDD HH:mm", cell: "20261124 14:30", expected: "2026-11-24", time: "14:30:00" },
  { pattern: "DD_MM_YYYY", cell: "24_11_2026", expected: "2026-11-24" },
  { pattern: "DD MM YY", cell: "24 11 26", expected: "2026-11-24" },
  { pattern: "YY.MM.DD", cell: "26.11.24", expected: "2026-11-24" },
  { pattern: "DD-MM-YYYY HH:mm:ss", cell: "24-11-2026 14:30:05", expected: "2026-11-24", time: "14:30:05" },
  { pattern: "D/M/YYYY", cell: "4/1/2026", expected: "2026-01-04" },
  { pattern: "YYYY-MM-DDTHH:mm:ss", cell: "2026-11-24T14:30:05", expected: "2026-11-24", time: "14:30:05" },
];

for (const row of CUSTOM_TABLE) {
  test(`custom pattern ${row.pattern}: ${row.cell}`, () => {
    assert.equal(validateDatePattern(row.pattern), null);
    const r = parseDateCell(row.cell, row.pattern);
    assert.equal(ymd(r), row.expected);
    assert.equal(r.ok && r.time, row.time ?? null);
  });
}

test("custom patterns that can't work are explained, not accepted", () => {
  assert.match(validateDatePattern("DD-MM")!, /one day, one month and one year/);
  assert.match(validateDatePattern("DD-MM-YYYY-YYYY")!, /one day, one month and one year/);
  assert.match(validateDatePattern("DD-MM-YYYY mm")!, /needs HH/);
  assert.match(validateDatePattern("")!, /Enter a pattern/);
  assert.equal(validateDatePattern("DD.MM.YYYY"), null);
});

test("a custom pattern with time tokens requires the time", () => {
  assert.equal(parseDateCell("24-11-2026", "DD-MM-YYYY HH:mm").ok, false);
});

test("extractTimeOfDay reads a Datum/Tijd value", () => {
  assert.equal(extractTimeOfDay("01-06-2026 12:34:56"), "12:34:56");
  assert.equal(extractTimeOfDay("01-06-2026"), null);
  assert.equal(extractTimeOfDay(null), null);
});

// ---- Amounts -------------------------------------------------------------

const comma: AmountFormat = { decimal: "comma", thousands: "period" };
const period: AmountFormat = { decimal: "period", thousands: "comma" };

const AMOUNT_TABLE: { cell: string; format: AmountFormat; expected: number }[] = [
  { cell: "1.594,90", format: comma, expected: 1594.9 },
  { cell: "1,594.90", format: period, expected: 1594.9 },
  { cell: "2639", format: comma, expected: 2639 },
  { cell: "2639", format: period, expected: 2639 },
  { cell: "20,00", format: comma, expected: 20 },
  { cell: "7", format: comma, expected: 7 },
  { cell: "1.234.567,89", format: comma, expected: 1234567.89 },
  { cell: "1 234,56", format: { decimal: "comma", thousands: "space" }, expected: 1234.56 },
  { cell: "1'234.56", format: { decimal: "period", thousands: "apostrophe" }, expected: 1234.56 },
  { cell: "-12,50", format: comma, expected: -12.5 },
  { cell: "+12,50", format: comma, expected: 12.5 },
  { cell: "12,50-", format: comma, expected: -12.5 },
  { cell: "(12,50)", format: comma, expected: -12.5 },
  { cell: "€ 12,50", format: comma, expected: 12.5 },
  { cell: "-€ 1.250,00", format: comma, expected: -1250 },
  { cell: "12,50 EUR", format: comma, expected: 12.5 },
];

for (const row of AMOUNT_TABLE) {
  test(`amount "${row.cell}" as ${row.format.decimal}/${row.format.thousands}`, () => {
    const r = parseAmountCell(row.cell, row.format);
    assert.deepEqual(r, { ok: true, value: row.expected });
  });
}

test("amounts that don't fit the format are rejected, not misread", () => {
  assert.equal(parseAmountCell("1.234,56", period).ok, false);
  assert.equal(parseAmountCell("12.5.0", comma).ok, false);
  assert.equal(parseAmountCell("abc", comma).ok, false);
  assert.equal(parseAmountCell("12 EUR 5", comma).ok, false);
  assert.deepEqual(parseAmountCell("", comma), { ok: false, reason: "empty" });
});

const AMOUNT_DETECT_TABLE: { name: string; values: string[]; expect: AmountFormat }[] = [
  { name: "european thousands", values: ["1.594,90", "20,00", "2639"], expect: { decimal: "comma", thousands: "period" } },
  { name: "us thousands", values: ["1,594.90", "20.00", "2639"], expect: { decimal: "period", thousands: "comma" } },
  { name: "comma decimals, whole numbers mixed", values: ["2639", "20,00", "7"], expect: { decimal: "comma", thousands: "none" } },
  { name: "period decimals, no thousands", values: ["12.50", "3.25"], expect: { decimal: "period", thousands: "none" } },
  { name: "space thousands", values: ["1 234,56", "12,50"], expect: { decimal: "comma", thousands: "space" } },
  { name: "1.500 settled by a neighbour", values: ["1.500", "20,00"], expect: { decimal: "comma", thousands: "period" } },
  { name: "1,500 settled by a neighbour", values: ["1,500", "20.50"], expect: { decimal: "period", thousands: "comma" } },
];

for (const row of AMOUNT_DETECT_TABLE) {
  test(`amount detection: ${row.name}`, () => {
    const d = detectAmountFormat(row.values);
    assert.equal(d.status, "detected");
    if (d.status === "detected") {
      // Same reading = same numbers for every value.
      for (const v of row.values) {
        assert.deepEqual(parseAmountCell(v, d.format), parseAmountCell(v, row.expect), v);
      }
    }
  });
}

test("amount detection: whole numbers only can't teach the separators", () => {
  const d = detectAmountFormat(["2639", "7", "2000"]);
  assert.equal(d.status === "detected" && d.usesSeparators, false);
});

test("amount detection: only '1.500' or '1,500' is ambiguous and asks", () => {
  for (const v of ["1.500", "1,500"]) {
    const d = detectAmountFormat([v]);
    assert.equal(d.status, "ambiguous", v);
    assert.deepEqual(
      d.status === "ambiguous" && d.readings.map((r) => r.example.value).sort((a, b) => a - b),
      [1.5, 1500],
      v,
    );
  }
});

test("amount detection: no consistent format", () => {
  assert.equal(detectAmountFormat(["12,50", "12.5.0"]).status, "none");
  assert.equal(detectAmountFormat(["12,50", "abc"]).status, "none");
  assert.equal(detectAmountFormat([]).status, "empty");
});

// ---- Sign ---------------------------------------------------------------

test("separate sign column: Af/Bij, Afschrijvingen/Bijschrijvingen, Debit/Credit", () => {
  const cases: [string[], string][] = [
    [["Af", "Bij"], "Af"],
    [["Afschrijvingen", "Bijschrijvingen"], "Afschrijvingen"],
    [["Debit", "Credit"], "Debit"],
  ];
  for (const [values, out] of cases) {
    assert.equal(guessExpenseValue(values), out);
    assert.deepEqual(applySign(100, out, out, false), { ok: true, amount: -100 });
    assert.deepEqual(applySign(100, values[1], out, false), { ok: true, amount: 100 });
  }
});

test("signed amounts keep their own sign; flipping inverts", () => {
  assert.deepEqual(applySign(-12.5, undefined, null, false), { ok: true, amount: -12.5 });
  assert.deepEqual(applySign(12.5, undefined, null, true), { ok: true, amount: -12.5 });
  // a sign column overrides the amount's own sign
  assert.deepEqual(applySign(-12.5, "Bij", "Af", false), { ok: true, amount: 12.5 });
});

test("an empty sign cell is a rejection, not silently income", () => {
  const r = applySign(10, "  ", "Af", false);
  assert.equal(r.ok, false);
});

test("warns when the sign setup lands every amount on one side", () => {
  assert.match(signWarning([1, 2, 3, 4, 5], true)!, /income/);
  assert.match(signWarning([-1, -2, -3, -4, -5], false)!, /expense/);
  assert.equal(signWarning([1, -2, 3, 4, 5], true), null);
  assert.equal(signWarning([1, 2], true), null);
});

// ---- Per-file settings, saved formats ----------------------------------

const SAVED: SavedColumnMapping = {
  date: "D",
  amount: "A",
  recipient: null,
  description: null,
  sign: null,
  counterpartyIban: null,
  decimalSeparator: "comma",
  thousandsSeparator: "period",
  dateFormat: "DD/MM/YYYY",
  expenseValue: null,
};

test("a saved format that fits the file is used without asking (even if all days are ≤ 12)", () => {
  const r = resolveParseSettings({
    dateValues: ["03/04/2026", "05/04/2026", "07/05/2026"],
    amountValues: ["1.500,00", "20,00"],
    signValues: null,
    saved: SAVED,
  });
  assert.deepEqual(r.problems, []);
  assert.equal(r.settings.dateFormat, "DMY"); // a pattern saved earlier keeps working
});

test("a saved format that doesn't fit sends the user to the mapping step with a reason", () => {
  const r = resolveParseSettings({
    dateValues: ["2026-11-24", "2026-11-25"],
    amountValues: ["1.500,00"],
    signValues: null,
    saved: SAVED,
  });
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /saved date format \(Day\/Month\/Year\) doesn't fit/);
  // detection still proposes the right format
  assert.equal(r.settings.dateFormat, "YMD");
});

test("ambiguous dates with nothing saved: format stays undecided and the file asks", () => {
  const r = resolveParseSettings({
    dateValues: ["03/04/2026", "05/04/2026", "07/05/2026"],
    amountValues: ["10,00"],
    signValues: null,
    saved: null,
  });
  assert.equal(r.settings.dateFormat, null);
  assert.match(r.problems[0], /more than one way/);
});

test("ambiguous amounts ask; mappings saved before thousands separators still work", () => {
  const asks = resolveParseSettings({ dateValues: ["24-11-2026"], amountValues: ["1.500"], signValues: null, saved: null });
  assert.equal(asks.settings.amountFormat, null);
  assert.match(asks.problems[0], /more than one way/);

  const legacy: SavedColumnMapping = { ...SAVED, thousandsSeparator: undefined, dateFormat: undefined };
  const ok = resolveParseSettings({ dateValues: ["24/11/2026", "25/11/2026"], amountValues: ["1.500,00"], signValues: null, saved: legacy });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.settings.dateFormat, "DMY");
});

test("a saved debit/credit value missing from the file is reported", () => {
  const saved = { ...SAVED, sign: "S", expenseValue: "Af" };
  const r = resolveParseSettings({ dateValues: ["24/11/2026"], amountValues: ["1,00"], signValues: ["Debit", "Credit"], saved });
  assert.match(r.problems.join(" "), /"Af" doesn't appear/);
  assert.equal(r.settings.expenseValue, "Debit");
});

// ---- Review sanity checks ---------------------------------------------

test("date range line and warnings", () => {
  const ok = summarizeDateRange(["2026-05-05T00:00:00.000Z", "2026-12-03T00:00:00.000Z"], "2026-12-07");
  assert.equal(ok?.label, "05-05-2026 to 03-12-2026");
  assert.deepEqual(ok?.warnings, []);

  const future = summarizeDateRange(["2026-05-05T00:00:00.000Z", "2027-01-04T00:00:00.000Z"], "2026-12-07");
  assert.match(future!.warnings.join(" "), /in the future \(latest 04-01-2027\)/);

  const old = summarizeDateRange(["1999-12-31T00:00:00.000Z", "2026-01-04T00:00:00.000Z"], "2026-12-07");
  assert.match(old!.warnings.join(" "), /before 2000/);

  const long = summarizeDateRange(["2020-01-01T00:00:00.000Z", "2026-01-04T00:00:00.000Z"], "2026-12-07");
  assert.match(long!.warnings.join(" "), /span 6\.0 years/);

  assert.equal(summarizeDateRange([], "2026-12-07"), null);
});

// ---- Dates: roles drawn from the values ---------------------------------

type Expect =
  | { status: "detected"; pattern: string; iso: string[]; whyIncludes?: string }
  | { status: "ambiguous"; candidates: string[] }
  | { status: "none" };

const ROLE_TABLE: { name: string; values: string[]; expect: Expect }[] = [
  {
    name: "month first, unpadded (5/1, 5/31, 6/1)",
    values: ["5/1/2026", "5/31/2026", "6/1/2026"],
    expect: { status: "detected", pattern: "MDY", iso: ["2026-05-01", "2026-05-31", "2026-06-01"], whyIncludes: "second number goes up to 31" },
  },
  {
    name: "day first, unpadded (31-5-2026)",
    values: ["31-5-2026", "1-6-2026"],
    expect: { status: "detected", pattern: "DMY", iso: ["2026-05-31", "2026-06-01"], whyIncludes: "first number goes up to 31" },
  },
  {
    name: "ISO 2026-05-31",
    values: ["2026-05-31", "2026-06-01"],
    expect: { status: "detected", pattern: "YMD", iso: ["2026-05-31", "2026-06-01"], whyIncludes: "four digits" },
  },
  {
    name: "compact 20260531",
    values: ["20260531", "20260601"],
    expect: { status: "detected", pattern: "YMD", iso: ["2026-05-31", "2026-06-01"] },
  },
  {
    name: "two-digit year with dots (31.05.26)",
    values: ["31.05.26", "01.06.26"],
    expect: { status: "detected", pattern: "DMY", iso: ["2026-05-31", "2026-06-01"] },
  },
  {
    name: "ambiguous 03/04/2026 only",
    values: ["03/04/2026"],
    expect: { status: "ambiguous", candidates: ["DMY", "MDY"] },
  },
  {
    name: "mixed padded and unpadded in one file",
    values: ["05/01/2026", "5/31/2026", "06/1/2026", "6/01/2026"],
    expect: { status: "detected", pattern: "MDY", iso: ["2026-05-01", "2026-05-31", "2026-06-01", "2026-06-01"] },
  },
  {
    name: "invalid 31/02/2026 leaves no reading",
    values: ["31/02/2026"],
    expect: { status: "none" },
  },
  {
    name: "a space as separator and a time",
    values: ["31 05 2026 14:30", "1 6 2026 09:05"],
    expect: { status: "detected", pattern: "DMY", iso: ["2026-05-31", "2026-06-01"] },
  },
];

for (const row of ROLE_TABLE) {
  test(`date roles: ${row.name}`, () => {
    const d = detectDateFormat(row.values);
    assert.equal(d.status, row.expect.status);
    if (row.expect.status === "detected" && d.status === "detected") {
      assert.equal(d.pattern, row.expect.pattern);
      assert.deepEqual(
        row.values.map((v) => {
          const p = parseDateCell(v, d.pattern);
          return p.ok ? p.iso.slice(0, 10) : p.reason;
        }),
        row.expect.iso,
      );
      if (row.expect.whyIncludes) assert.match(d.why, new RegExp(row.expect.whyIncludes));
    }
    if (row.expect.status === "ambiguous" && d.status === "ambiguous") {
      assert.deepEqual(d.candidates, row.expect.candidates);
    }
  });
}

test("padding never matters: 5/1/2026 and 05/01/2026 are the same reading", () => {
  for (const f of ["DMY", "MDY"]) {
    assert.deepEqual(parseDateCell("5/1/2026", f), parseDateCell("05/01/2026", f));
  }
});

test("a part that is ever above 31 or 12 is placed by elimination", () => {
  // 5/13/2026: 13 cannot be a month -> second part is the day
  assert.equal(detectDateFormat(["5/13/2026"]).status === "detected", true);
  // 2-digit year first only when a number above 31 proves it
  const d = detectDateFormat(["99-05-31", "98-06-01"]);
  assert.ok(d.status === "detected" && d.pattern === "YMD");
});

test("custom patterns read 1 or 2 digits for D/DD and M/MM", () => {
  for (const pattern of ["DD-MM-YYYY", "D-M-YYYY", "D-MM-YYYY", "DD-M-YYYY"]) {
    assert.equal(ymd(parseDateCell("5-1-2026", pattern)), "2026-01-05", pattern);
    assert.equal(ymd(parseDateCell("05-01-2026", pattern)), "2026-01-05", pattern);
  }
  assert.equal(ymd(parseDateCell("2026.5.31 14:30", "YYYY.M.D HH:mm")), "2026-05-31");
  assert.equal(validateDatePattern("DMY"), null);
});

test("saved formats keep working: old patterns map to the order they read", () => {
  for (const [saved, label] of [["DD-MM-YYYY", "Day/Month/Year"], ["MM/DD/YYYY", "Month/Day/Year"], ["YYYYMMDD", "Year/Month/Day"]]) {
    assert.equal(describeDateFormat(saved), label);
  }
  assert.equal(ymd(parseDateCell("5/31/2026", "MM/DD/YYYY")), "2026-05-31"); // was rejected as unpadded
});

// ---- Amount column auto-detection ---------------------------------------

const HEADERS = ["Datum", "Naam", "Omschrijving", "Transactiereferentie", "Bruto", "Netto", "Valuta"];
const mk = (n: number, over: Partial<Record<string, string>> = {}): Record<string, string> => ({
  Datum: `${(n % 28) + 1}/1/2026`,
  Naam: `Shop ${n}`,
  Omschrijving: "Betaling",
  Transactiereferentie: String(100000000 + n),
  Bruto: `${(n + 1) * 3},50`,
  Netto: `${(n + 1) * 3 - 1},20`,
  Valuta: "EUR",
  ...over,
});

test("amount column: Bruto and Netto present -> gross, with a note about net", () => {
  const rows = Array.from({ length: 20 }, (_, i) => mk(i));
  const found = detectAmountColumn(HEADERS, rows, ["Datum", "Transactiereferentie"]);
  assert.equal(found?.column, "Bruto");
  assert.match(found?.note ?? "", /Netto/);
});

test("amount column: a Bedrag column wins and needs no note", () => {
  const headers = ["Datum", "Bedrag", "Saldo"];
  const rows = Array.from({ length: 10 }, (_, i) => ({ Datum: "1/1/2026", Bedrag: `${i + 1},00`, Saldo: `${100 + i},00` }));
  const found = detectAmountColumn(headers, rows, ["Datum"]);
  assert.deepEqual(found, { column: "Bedrag", note: null });
});

test("amount column: a file with no numeric column finds nothing", () => {
  const headers = ["Datum", "Naam", "Omschrijving", "Transactiereferentie"];
  const rows = Array.from({ length: 10 }, (_, i) => ({
    Datum: "5/1/2026",
    Naam: `Shop ${i}`,
    Omschrijving: "iets",
    Transactiereferentie: `REF-${i}`,
  }));
  assert.equal(detectAmountColumn(headers, rows), null);
});

test("amount column: dates, ids and mostly-empty columns are not amounts", () => {
  const headers = ["Compact", "Id", "Sparse", "Waarde"];
  const rows = Array.from({ length: 20 }, (_, i) => ({
    Compact: `202605${String((i % 28) + 1).padStart(2, "0")}`,
    Id: String(900000 + i),
    Sparse: i === 0 ? "5,00" : "",
    Waarde: `${i + 1},00`,
  }));
  assert.equal(detectAmountColumn(headers, rows)?.column, "Waarde");
});

test("currency warning counts rows that are not EUR", () => {
  const rows = [mk(0), mk(1, { Valuta: "USD" }), mk(2, { Valuta: "usd" }), mk(3, { Valuta: "GBP" }), mk(4, { Valuta: "" })];
  const w = detectForeignCurrency(HEADERS, rows);
  assert.deepEqual(w && { other: w.other, total: w.total, currencies: w.currencies }, { other: 3, total: 5, currencies: ["USD", "GBP"] });
  assert.equal(detectForeignCurrency(HEADERS, [mk(0), mk(1)]), null);
  assert.equal(detectForeignCurrency(["Datum", "Bruto"], [{ Datum: "x", Bruto: "1" }]), null);
});

test("structure: completely empty file", () => {
  assert.equal(analyzeCsvStructure([]).kind, "empty");
  assert.equal(analyzeCsvStructure([[""], ["", ""]]).kind, "empty");
});

test("structure: header-only file has no transactions", () => {
  assert.equal(analyzeCsvStructure([["Datum", "Naam", "Omschrijving", "Bruto"]]).kind, "no-transactions");
});

test("structure: metadata-only report (RH/RD/RF) has no transactions", () => {
  const rows = [
    ["RH", "2026-05-01", "2026-05-31"],
    ["RH", "Rapport", "Account"],
    ["RH", "Periode", "Mei"],
    ["RD", "Datum", "Naam", "Omschrijving", "Bruto", "Netto"],
    ["RF", "Totaal aantal records", "0"],
  ];
  assert.equal(analyzeCsvStructure(rows).kind, "no-transactions");
});

test("structure: text that is not a table shows a raw preview", () => {
  const res = analyzeCsvStructure([["Hello"], ["this is"], ["not a table"]]);
  assert.equal(res.kind, "no-table");
  if (res.kind === "no-table") assert.equal(res.preview.length, 3);
});

test("structure: a normal file is unchanged", () => {
  const rows = [
    ["Datum", "Naam", "Bedrag"],
    ["31-05-2026", "Shop", "-12,50"],
    ["1-6-2026", "Employer", "2.500,00"],
  ];
  assert.equal(analyzeCsvStructure(rows).kind, "ok");
});
