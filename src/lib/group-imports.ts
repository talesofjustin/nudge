// Groups the "Needs review" imports per account: one row per account with
// the combined period and summed progress; the individual imports stay
// available as a sub-list. Groups keep the order of their most recent import.

export type GroupableImport = {
  importId: string;
  accountId: string;
  accountName: string;
  bookName: string | null;
  statementStartDate: string | null;
  statementEndDate: string | null;
  totalCount: number;
  categorizedCount: number;
};

export type ImportGroup<T extends GroupableImport> = {
  accountId: string;
  accountName: string;
  // Book name when all imports share it, "Several books" when they differ.
  bookName: string | null;
  statementStartDate: string | null;
  statementEndDate: string | null;
  totalCount: number;
  categorizedCount: number;
  imports: T[];
};

export function groupImportsByAccount<T extends GroupableImport>(items: T[]): ImportGroup<T>[] {
  const groups = new Map<string, ImportGroup<T>>();
  for (const item of items) {
    const g = groups.get(item.accountId);
    if (!g) {
      groups.set(item.accountId, {
        accountId: item.accountId,
        accountName: item.accountName,
        bookName: item.bookName,
        statementStartDate: item.statementStartDate,
        statementEndDate: item.statementEndDate,
        totalCount: item.totalCount,
        categorizedCount: item.categorizedCount,
        imports: [item],
      });
      continue;
    }
    g.imports.push(item);
    g.totalCount += item.totalCount;
    g.categorizedCount += item.categorizedCount;
    if (g.bookName !== item.bookName) g.bookName = g.bookName && item.bookName ? "Several books" : (g.bookName ?? item.bookName);
    if (item.statementStartDate && (!g.statementStartDate || item.statementStartDate < g.statementStartDate)) {
      g.statementStartDate = item.statementStartDate;
    }
    if (item.statementEndDate && (!g.statementEndDate || item.statementEndDate > g.statementEndDate)) {
      g.statementEndDate = item.statementEndDate;
    }
  }
  return Array.from(groups.values());
}
