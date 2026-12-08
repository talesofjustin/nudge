import { test } from "node:test";
import assert from "node:assert/strict";
import { unionIds } from "./union-ids";

test("a row hit by both the category and the book change counts once", () => {
  assert.deepEqual(unionIds(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  assert.deepEqual(unionIds([], []), []);
});
