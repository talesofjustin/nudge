import { test } from "node:test";
import assert from "node:assert/strict";
import { applyImportPeriod, parseFiltersFromParams } from "./transaction-filters";

const range = { from: "2026-12-01", to: "2026-12-31" };
const period = { start: "2026-09-01", end: "2026-09-30" };

test("import link switches to the import's period", () => {
  const params = { import: "i1" };
  const f = applyImportPeriod(parseFiltersFromParams(params, range), params, period);
  assert.equal(f.period, "custom");
  assert.equal(f.dateFrom, "2026-09-01");
  assert.equal(f.dateTo, "2026-09-30");
});

test("normal visit keeps the default period", () => {
  const f = applyImportPeriod(parseFiltersFromParams({}, range), {}, period);
  assert.equal(f.period, "month");
  assert.equal(f.dateFrom, "2026-12-01");
});

test("explicit range in the link wins", () => {
  const params = { import: "i1", from: "2026-01-01", to: "2026-01-31" };
  const f = applyImportPeriod(parseFiltersFromParams(params, range), params, period);
  assert.equal(f.dateFrom, "2026-01-01");
});

test("import without dates keeps defaults", () => {
  const params = { import: "i1" };
  const f = applyImportPeriod(parseFiltersFromParams(params, range), params, { start: null, end: null });
  assert.equal(f.period, "month");
});
