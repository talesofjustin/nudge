"use client";

import { useRef, useState, type DragEvent } from "react";
import { Card } from "@/components/ui/card";
import { IconChip } from "@/components/ui/icon-chip";
import { UploadIcon } from "@/components/icons/dashboard-icons";
import { ProcessingIndicator } from "@/components/import/processing-indicator";

export function UploadStep({
  onFiles,
  reading,
  error,
  fileErrors = [],
  preview = null,
}: {
  // One CSV, or one or more PDF statements; the wizard decides what a mix
  // of files means.
  onFiles: (files: File[]) => void;
  reading: boolean;
  error: string | null;
  // Files that were read but can't be imported, each with why.
  fileErrors?: { fileName: string; error: string }[];
  // First raw lines of a file that is not a transaction table.
  preview?: string[] | null;
}) {
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onFiles(files);
  }

  if (reading) {
    return (
      <Card>
        <ProcessingIndicator variant="reading" />
      </Card>
    );
  }

  return (
    <Card>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-16 text-center transition-colors ${
          dragOver ? "border-violet-400 bg-canvas" : "border-border"
        }`}
      >
        <IconChip tone="violet" size={48}>
          <UploadIcon className="h-5 w-5" />
        </IconChip>

        <p className="text-[15px] font-medium text-foreground">
          Drag and drop your CSV or PDF statements here, or click to browse
        </p>
        <p className="text-[13px] text-muted">A CSV export, or one or more PDF statements (ING Creditcard) — PDFs are read on our server and never sent anywhere else</p>

        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv,.pdf,application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) onFiles(files);
            e.target.value = "";
          }}
        />
      </div>

      {error && (
        <p className="mt-4 text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      {preview && preview.length > 0 && (
        <div className="mt-3 rounded-xl border border-border bg-canvas px-4 py-3">
          <p className="mb-1.5 text-[12px] font-medium text-muted">First lines of the file</p>
          <pre className="overflow-x-auto text-[12px] leading-relaxed whitespace-pre text-foreground">
            {preview.join("\n")}
          </pre>
        </div>
      )}
      {fileErrors.length > 0 && (
        <ul className="mt-4 flex flex-col gap-2" role="alert">
          {fileErrors.map((f) => (
            <li key={f.fileName} className="rounded-xl border border-danger bg-surface px-4 py-3 text-[13px] text-danger">
              <span className="font-medium">{f.fileName}</span>: {f.error} Nothing was imported from this file.
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
