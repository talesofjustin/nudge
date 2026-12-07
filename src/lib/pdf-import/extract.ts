import { getDocumentProxy } from "unpdf";
import type { StatementPages } from "./types";

// Server-side text extraction with a local library (pdf.js via unpdf): no
// OCR and no external service, the file never leaves this process.

export class PdfTextError extends Error {
  constructor(
    readonly kind: "no-text" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

type TextItem = { str: string; transform: number[] };

// Lines are rebuilt from positioned text: items sharing (roughly) the same
// baseline form one line, ordered left to right.
export async function extractPdfPages(data: Uint8Array): Promise<StatementPages> {
  let pdf;
  try {
    pdf = await getDocumentProxy(data);
  } catch {
    throw new PdfTextError("invalid", "This file couldn't be opened as a PDF.");
  }

  const pages: StatementPages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const items = (content.items as unknown[]).filter(
      (i): i is TextItem => typeof (i as TextItem).str === "string" && (i as TextItem).str.trim() !== "",
    );
    items.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4]);

    const lines: { y: number; parts: { x: number; text: string }[] }[] = [];
    for (const item of items) {
      const y = item.transform[5];
      const line = lines.find((l) => Math.abs(l.y - y) <= 3);
      const part = { x: item.transform[4], text: item.str.trim() };
      if (line) line.parts.push(part);
      else lines.push({ y, parts: [part] });
    }
    lines.sort((a, b) => b.y - a.y);
    pages.push(lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((x) => x.text).join(" ")));
  }

  const characters = pages.flat().join("").replace(/\s/g, "").length;
  if (characters < 20) {
    throw new PdfTextError(
      "no-text",
      "This PDF has no readable text layer (it may be a scan), and text is not recognised from images.",
    );
  }
  return pages;
}
