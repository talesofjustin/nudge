// A suggestion a single click can confirm: a plain (not split, not transfer)
// transaction whose category was auto-applied and not yet reviewed.
export function isSuggestion(r: {
  categorySource: "manual" | "auto" | null;
  reviewedAt: string | null;
  categoryId: string | null;
  isTransfer: boolean;
  splits: unknown[];
}): boolean {
  return r.categorySource === "auto" && !r.reviewedAt && !!r.categoryId && !r.isTransfer && r.splits.length === 0;
}
