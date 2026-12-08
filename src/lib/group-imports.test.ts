import { test } from "node:test";
import assert from "node:assert/strict";
import { groupImportsByAccount, type GroupableImport } from "./group-imports";

function imp(id: string, accountId: string, start: string | null, end: string | null, done: number, total: number, book: string | null = "Private"): GroupableImport {
  return { importId: id, accountId, accountName: accountId.toUpperCase(), bookName: book, statementStartDate: start, statementEndDate: end, categorizedCount: done, totalCount: total };
}

test("imports of one account become one group with summed progress and combined period", () => {
  const groups = groupImportsByAccount([
    imp("i3", "card", "2026-03-01", "2026-03-31", 5, 10),
    imp("i1", "card", "2026-01-01", "2026-01-31", 2, 8),
    imp("i2", "card", "2026-02-01", "2026-02-28", 0, 4),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].totalCount, 22);
  assert.equal(groups[0].categorizedCount, 7);
  assert.equal(groups[0].statementStartDate, "2026-01-01");
  assert.equal(groups[0].statementEndDate, "2026-03-31");
  assert.deepEqual(groups[0].imports.map((i) => i.importId), ["i3", "i1", "i2"]);
});

test("accounts keep the order of their most recent import; a single import stays alone", () => {
  const groups = groupImportsByAccount([imp("a1", "bank", null, null, 1, 2), imp("c1", "card", "2026-01-01", "2026-01-31", 0, 3), imp("a2", "bank", null, null, 0, 1)]);
  assert.deepEqual(groups.map((g) => g.accountId), ["bank", "card"]);
  assert.equal(groups[1].imports.length, 1);
  assert.equal(groups[0].statementStartDate, null);
});

test("different books in one account show as several books", () => {
  const groups = groupImportsByAccount([imp("a", "x", null, null, 0, 1, "Private"), imp("b", "x", null, null, 0, 1, "Business")]);
  assert.equal(groups[0].bookName, "Several books");
});
