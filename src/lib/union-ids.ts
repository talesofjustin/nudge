// The rows touched by one "Remember for" action: category changes and book
// fills can hit the same row, which counts once in the toast.
export function unionIds(...lists: string[][]): string[] {
  return Array.from(new Set(lists.flat()));
}
