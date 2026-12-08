import { test } from "node:test";
import assert from "node:assert/strict";
import { categoriesForBook, groupBookIds, isInBook, normalizeScope, scopeLabel } from "./category-scope";

const cats = [
  { id: "a" },
  { id: "b", bookIds: [] },
  { id: "p", bookIds: ["private"] },
  { id: "x", bookIds: ["biz"] },
  { id: "both", bookIds: ["private", "biz"] },
];

test("a book sees its own and unscoped categories", () => {
  assert.deepEqual(categoriesForBook(cats, "private").map((c) => c.id), ["a", "b", "p", "both"]);
  assert.deepEqual(categoriesForBook(cats, "biz").map((c) => c.id), ["a", "b", "x", "both"]);
});

test("no book (All) shows everything", () => {
  assert.equal(categoriesForBook(cats, null).length, 5);
});

test("isInBook", () => {
  assert.equal(isInBook({ id: "q" }, "private"), true);
  assert.equal(isInBook({ id: "q", bookIds: ["biz"] }, "private"), false);
});

test("normalizeScope: all books or none means available everywhere", () => {
  const all = ["private", "biz"];
  assert.deepEqual(normalizeScope(["private", "biz"], all), []);
  assert.deepEqual(normalizeScope([], all), []);
  assert.deepEqual(normalizeScope(["biz"], all), ["biz"]);
  assert.deepEqual(normalizeScope(["gone"], all), []);
});

test("scopeLabel and groupBookIds", () => {
  const books = [
    { id: "private", name: "Private" },
    { id: "biz", name: "Business" },
  ];
  assert.equal(scopeLabel({ id: "a" }, books), "All books");
  assert.equal(scopeLabel({ id: "a", bookIds: ["biz"] }, books), "Business");
  const g = groupBookIds([
    { category_id: "c1", book_id: "private" },
    { category_id: "c1", book_id: "biz" },
  ]);
  assert.deepEqual(g.get("c1"), ["private", "biz"]);
});
