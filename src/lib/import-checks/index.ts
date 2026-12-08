import * as transferDetectionCheck from "./transfer-detection-check";
import * as categorySuggestionCheck from "./category-suggestion-check";
import type { ImportCheck } from "./types";

// Registry the review step runs against. Add a new check by adding a module
// (same shape: `CHECK_ID` + `run(ctx)`) and registering it here — the review
// step itself never needs to change. (File-level duplicate detection used to
// live here too; row-level dedup in the review step replaced it entirely.
// Book assignment is deliberately NOT a check: the import never asks for
// books. Rows resolve via recipient book rule > account default, and the
// rest are imported without a book and sorted out on Transactions.)
export const IMPORT_CHECKS: ImportCheck[] = [
  { id: transferDetectionCheck.CHECK_ID, run: transferDetectionCheck.run },
  { id: categorySuggestionCheck.CHECK_ID, run: categorySuggestionCheck.run },
];

export type { ImportCheck, ImportCheckContext, ImportFlag, FlagAction, FlagItem } from "./types";
