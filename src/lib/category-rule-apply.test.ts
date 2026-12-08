import { test } from "node:test";
import assert from "node:assert/strict";
import { planCategoryRules, type RuleTx } from "./category-rule-apply";

function tx(id: string, patch: Partial<RuleTx> = {}): RuleTx {
  return {
    id,
    recipient: "Albert Heijn",
    counterpartyIban: null,
    categoryId: null,
    categorySource: null,
    reviewedAt: null,
    hasSplits: false,
    ...patch,
  };
}

const rule = { recipient: "Albert Heijn", counterpartyIban: null, categoryId: "groceries" };

test("a rule fills uncategorised and unconfirmed auto rows across months, nothing else", () => {
  const txs = [
    tx("jan"),
    tx("feb", { categoryId: "food", categorySource: "auto" }),
    tx("mar", { categoryId: "food", categorySource: "manual" }),
    tx("apr", { categoryId: "food", categorySource: "auto", reviewedAt: "2026-04-02T00:00:00Z" }),
    tx("may", { hasSplits: true }),
    tx("jun", { categoryId: "groceries", categorySource: "auto" }),
    tx("other", { recipient: "Jumbo" }),
  ];
  const plan = planCategoryRules(txs, [rule], []);
  assert.deepEqual(
    plan.changes.map((c) => c.id),
    ["jan", "feb"],
  );
  assert.equal(plan.recipients, 1);
  assert.deepEqual(plan.changes[1].previous, { categoryId: "food", categorySource: "auto", reviewedAt: null });
});

test("transfers and excluded rows are never touched", () => {
  const txs = [tx("a"), tx("b"), tx("c", { recipient: "Own savings" })];
  const plan = planCategoryRules(
    txs,
    [rule, { recipient: "Own savings", counterpartyIban: null, categoryId: "x" }],
    [{ recipient: "Own savings", isOwnAccount: true }],
    new Set(["a"]),
  );
  assert.deepEqual(
    plan.changes.map((c) => c.id),
    ["b"],
  );
});

test("matching follows the import identity: IBAN rules for rows with that IBAN, name rules otherwise", () => {
  const txs = [
    tx("iban", { counterpartyIban: "NL01 BANK 0000 0000 01" }),
    tx("name"),
    tx("otherIban", { counterpartyIban: "NL02BANK0000000002" }),
  ];
  const plan = planCategoryRules(
    txs,
    [rule, { recipient: "Albert Heijn", counterpartyIban: "NL01BANK0000000001", categoryId: "household" }],
    [],
  );
  assert.deepEqual(
    plan.changes.map((c) => [c.id, c.categoryId]),
    [
      ["iban", "household"],
      ["name", "groceries"],
    ],
  );
  assert.equal(plan.ambiguous, 0);
});

test("two rules with the same identity and different categories are skipped as ambiguous", () => {
  const plan = planCategoryRules([tx("a")], [rule, { ...rule, recipient: "albert heijn ", categoryId: "food" }], []);
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.ambiguous, 1);
});

test("skipUnchanged=false keeps rows that already hold the category, so a count taken before choosing matches the apply", () => {
  const txs = [tx("a"), tx("b", { categoryId: "groceries", categorySource: "auto" })];
  assert.deepEqual(planCategoryRules(txs, [rule], []).changes.map((c) => c.id), ["a"]);
  assert.deepEqual(planCategoryRules(txs, [rule], [], new Set(), false).changes.map((c) => c.id), ["a", "b"]);
});
