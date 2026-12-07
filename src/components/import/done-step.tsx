"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import confetti from "canvas-confetti";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { IconChip } from "@/components/ui/icon-chip";
import { CheckIcon } from "@/components/icons/dashboard-icons";
import { formatStatementPeriod } from "@/lib/statement-period";

export function DoneStep({
  count,
  accountName,
  alreadyImportedCount,
  deselectedCount,
  rejectedCount,
  files,
  statementStartDate,
  statementEndDate,
  onImportAnother,
}: {
  count: number;
  accountName: string;
  alreadyImportedCount: number;
  deselectedCount: number;
  rejectedCount: number;
  // Present for multi-file (PDF) imports: one line per file.
  files?: { fileName: string; count: number; alreadyImportedCount: number; rejectedCount: number }[];
  statementStartDate: string | null;
  statementEndDate: string | null;
  onImportAnother: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvasRef.current) return;
    // Scoped confetti instance bound to a canvas sized to this card (via
    // `resize: true`) — particles are drawn and clipped within the card's
    // own bounds instead of bursting across the full viewport.
    const scopedConfetti = confetti.create(canvasRef.current, {
      resize: true,
      useWorker: false,
    });
    scopedConfetti({
      particleCount: 120,
      spread: 80,
      startVelocity: 45,
      origin: { y: 0.6 },
      colors: ["#7c3aed", "#a855f7", "#34d399", "#60a5fa"],
    });
  }, []);

  const statementPeriod = formatStatementPeriod(statementStartDate, statementEndDate);

  return (
    <Card className="relative flex flex-col items-center gap-3 overflow-hidden py-16 text-center">
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      <IconChip tone="mint" size={48}>
        <CheckIcon className="h-5 w-5" />
      </IconChip>
      <h2 className="text-[20px] font-semibold text-ink">Import finished</h2>

      <div className="mt-1 flex flex-col gap-1 text-[14px] text-muted">
        <p>
          <span className="font-medium text-foreground">
            {count} transaction{count === 1 ? "" : "s"}
          </span>{" "}
          imported to <span className="font-medium text-foreground">{accountName}</span>
        </p>
        {alreadyImportedCount > 0 && <p>{alreadyImportedCount} already imported before</p>}
        {deselectedCount > 0 && <p>{deselectedCount} left out by you</p>}
        {rejectedCount > 0 && (
          <p className="font-medium text-danger">
            {rejectedCount} row{rejectedCount === 1 ? "" : "s"} could not be read and {rejectedCount === 1 ? "was" : "were"} not imported
          </p>
        )}
        {statementPeriod && <p>Statement period: {statementPeriod}</p>}
        {files && files.length > 1 && (
          <ul className="mt-2 flex flex-col gap-0.5 text-[12.5px]">
            {files.map((f) => (
              <li key={f.fileName}>
                <span className="font-medium text-foreground">{f.fileName}</span>: {f.count} imported
                {f.alreadyImportedCount > 0 ? `, ${f.alreadyImportedCount} already imported` : ""}
                {f.rejectedCount > 0 ? `, ${f.rejectedCount} rejected` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-3 flex gap-3">
        <Link href="/transactions">
          <Button>Go to Transactions</Button>
        </Link>
        <Button variant="ghost" type="button" onClick={onImportAnother}>
          Import another statement
        </Button>
      </div>
    </Card>
  );
}
