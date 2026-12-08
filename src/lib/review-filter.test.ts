import { test } from "node:test";
import assert from "node:assert/strict";
import { chipVisible } from "./review-filter";

test("chip is hidden only when idle and empty", () => {
  assert.equal(chipVisible(0, false), false);
  assert.equal(chipVisible(3, false), true);
});
test("an active filter keeps its chip even at zero", () => {
  assert.equal(chipVisible(0, true), true);
});
