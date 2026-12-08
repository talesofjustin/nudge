// Header names as banks write them are not stable: a trailing space comes and
// goes ("Bruto " vs "Bruto"), capitals change, accents appear. Every place that
// matches a header by name (column guesses, amount detection, saved mappings)
// compares the normalized form, never the raw string.

export function normalizeHeader(header: string | null | undefined): string {
  return (header ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[\s  ]+/g, " ")
    .trim()
    .toLowerCase();
}

// The file's own header that a saved name refers to: the exact name first,
// otherwise the one that is equal after normalization. Null when absent.
export function resolveHeader(name: string | null | undefined, headers: string[]): string | null {
  if (!name) return null;
  if (headers.includes(name)) return name;
  const wanted = normalizeHeader(name);
  if (!wanted) return null;
  return headers.find((h) => normalizeHeader(h) === wanted) ?? null;
}

// Label for a column whose header cell is empty.
export function emptyHeaderLabel(index: number): string {
  return `(column ${index + 1})`;
}

// Papa Parse transformHeader: an empty header gets a positional name so it can
// be shown and mapped like any other column. Everything else stays as written.
export function nameBlankHeader(header: string, index: number): string {
  return header.trim() === "" ? emptyHeaderLabel(index) : header;
}
