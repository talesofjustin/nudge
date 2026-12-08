"use client";

import { useState } from "react";
import Link from "next/link";
import type { ImportReviewItem } from "@/app/(app)/import/review-queue-actions";
import { groupImportsByAccount } from "@/lib/group-imports";
import { ChevronRightIcon } from "@/components/icons/dashboard-icons";

function formatPeriod(start: string | null, end: string | null): string {
  if (!start || !end) return "Unknown period";
  const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
  return `${fmt(start)} – ${fmt(end)}`;
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex shrink-0 items-center gap-3">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-canvas">
        <div className="h-full rounded-full bg-violet-400" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-[68px] shrink-0 text-right text-[12.5px] font-medium text-muted">
        {done} of {total}
      </span>
    </div>
  );
}

// Surfaced above the upload area so pending review work is one of the first
// things visible. One row per account (several statements of one card are
// one piece of work); an account with several imports expands to list them.
// Hidden entirely (not an empty state) when the queue is empty.
export function ImportReviewQueue({ items }: { items: ImportReviewItem[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (items.length === 0) return null;

  const groups = groupImportsByAccount(items);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="shadow-soft overflow-hidden rounded-xl border border-border bg-surface">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-[14px] font-semibold text-foreground">Needs review</h2>
        <p className="mt-0.5 text-[12.5px] text-muted">
          {groups.length} account{groups.length === 1 ? "" : "s"} still {groups.length === 1 ? "has" : "have"} uncategorized
          transactions
          {items.length > groups.length ? ` (${items.length} imports)` : ""}.
        </p>
      </div>
      <div className="flex flex-col divide-y divide-border">
        {groups.map((g) => {
          const head = (
            <>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-[13.5px] font-medium text-foreground">{g.accountName}</span>
                  {g.bookName && <span className="text-[12px] text-muted-2">· {g.bookName}</span>}
                  {g.imports.length > 1 && (
                    <span className="text-[12px] text-muted-2">· {g.imports.length} imports</span>
                  )}
                </div>
                <p className="mt-0.5 text-[12px] text-muted">{formatPeriod(g.statementStartDate, g.statementEndDate)}</p>
              </div>
              <Progress done={g.categorizedCount} total={g.totalCount} />
            </>
          );

          if (g.imports.length === 1) {
            return (
              <Link
                key={g.accountId}
                href={`/transactions?import=${g.imports[0].importId}`}
                className="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-canvas"
              >
                {head}
              </Link>
            );
          }

          const expanded = open.has(g.accountId);
          return (
            <div key={g.accountId}>
              <button
                type="button"
                onClick={() => toggle(g.accountId)}
                aria-expanded={expanded}
                className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-canvas"
              >
                <ChevronRightIcon className={`h-3.5 w-3.5 shrink-0 text-muted-2 transition-transform ${expanded ? "rotate-90" : ""}`} />
                {head}
              </button>
              {expanded && (
                <div className="flex flex-col divide-y divide-border border-t border-border bg-canvas/50">
                  {g.imports.map((item) => (
                    <Link
                      key={item.importId}
                      href={`/transactions?import=${item.importId}`}
                      className="flex items-center justify-between gap-4 py-2.5 pr-4 pl-11 transition-colors hover:bg-canvas"
                    >
                      <p className="text-[12.5px] text-muted">{formatPeriod(item.statementStartDate, item.statementEndDate)}</p>
                      <Progress done={item.categorizedCount} total={item.totalCount} />
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
