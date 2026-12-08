import { test } from "node:test";
import assert from "node:assert/strict";
import { isSuggestion } from "./suggestion";

const base = { categorySource: "auto" as const, reviewedAt: null, categoryId: "c1", isTransfer: false, splits: [] };

test("unreviewed auto category is a suggestion", () => {
  assert.equal(isSuggestion(base), true);
});
test("reviewed or manual is not", () => {
  assert.equal(isSuggestion({ ...base, reviewedAt: "2026-01-01" }), false);
  assert.equal(isSuggestion({ ...base, categorySource: "manual" }), false);
});
test("no category, transfer or split is not", () => {
  assert.equal(isSuggestion({ ...base, categoryId: null }), false);
  assert.equal(isSuggestion({ ...base, isTransfer: true }), false);
  assert.equal(isSuggestion({ ...base, splits: [{}] }), false);
});
