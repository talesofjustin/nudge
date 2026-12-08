// Categories per book. `bookIds` empty or missing = available in every book.

export type ScopedCategory = { id: string; bookIds?: string[] };

export function isInBook(c: ScopedCategory, bookId: string): boolean {
  return !c.bookIds || c.bookIds.length === 0 || c.bookIds.includes(bookId);
}

// The list a book shows: its own categories plus the all-book ones. A null
// book (or "all") shows everything.
export function categoriesForBook<T extends ScopedCategory>(categories: T[], bookId: string | null): T[] {
  if (!bookId) return categories;
  return categories.filter((c) => isInBook(c, bookId));
}

// A scope as stored: selecting every book means "available everywhere", which
// is stored as no rows at all. Never an empty selection.
export function normalizeScope(selected: string[], allBookIds: string[]): string[] {
  const set = new Set(selected.filter((id) => allBookIds.includes(id)));
  return set.size === 0 || set.size === allBookIds.length ? [] : allBookIds.filter((id) => set.has(id));
}

export function scopeLabel(c: ScopedCategory, books: { id: string; name: string }[]): string {
  if (!c.bookIds || c.bookIds.length === 0) return "All books";
  return books.filter((b) => c.bookIds!.includes(b.id)).map((b) => b.name).join(", ") || "All books";
}

export function groupBookIds(links: { category_id: string; book_id: string }[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const l of links) map.set(l.category_id, [...(map.get(l.category_id) ?? []), l.book_id]);
  return map;
}
