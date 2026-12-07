import { createClient } from "@/lib/supabase/server";
import { PdfTextError, extractPdfPages } from "@/lib/pdf-import/extract";
import { parseStatementPages, type PdfFileOutcome } from "@/lib/pdf-import";

// Parses ONE statement PDF in this process and returns its transactions as
// JSON. Nothing is stored and no external service is involved; the importer
// then reviews and imports through the same path as CSV rows.
const MAX_BYTES = 10 * 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "You must be logged in." }, { status: 401 });

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file was sent." }, { status: 400 });

  const fileName = file.name || "statement.pdf";
  const fail = (kind: Extract<PdfFileOutcome, { ok: false }>["kind"], error: string): Response =>
    Response.json({ ok: false, fileName, kind, error } satisfies PdfFileOutcome);

  if (file.size > MAX_BYTES) return fail("invalid", "This file is larger than 10 MB, which is far more than a statement.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") return fail("invalid", "This file isn't a PDF.");

  try {
    const pages = await extractPdfPages(bytes);
    return Response.json(parseStatementPages(fileName, pages));
  } catch (err) {
    if (err instanceof PdfTextError) return fail(err.kind, err.message);
    console.error("[pdf-import] unexpected failure:", err);
    return fail("invalid", "This PDF couldn't be read.");
  }
}
