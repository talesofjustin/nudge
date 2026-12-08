"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import {
  COLUMN_ROLE_LABELS,
  MAPPING_COLUMN_KEYS,
  assignColumnRole,
  rolesForColumn,
  type ColumnMapping,
  type ColumnRole,
  type ParsedRow,
} from "@/lib/csv";

const PREVIEW_ROWS = 8;
// Cells longer than this are truncated and get a tooltip with the full value.
const LONG_CELL = 28;

// Pastel tag per role, same tint vocabulary as the rest of the app.
const ROLE_TAG: Record<ColumnRole, string> = {
  date: "bg-violet-50 text-violet-600",
  amount: "tint-mint text-foreground",
  recipient: "tint-amber text-foreground",
  description: "bg-canvas text-muted border border-border",
  counterpartyIban: "tint-coral text-foreground",
  reference: "bg-canvas text-muted border border-border",
  sign: "bg-violet-50 text-violet-600",
};

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-violet-600" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Cell({ value }: { value: string }) {
  const text = value?.trim() ?? "";
  if (!text) return <span className="text-muted-2">—</span>;
  if (text.length <= LONG_CELL) return <span>{text}</span>;
  return (
    <Tooltip content={<span className="break-words">{text}</span>}>
      <span className="block max-w-[14rem] cursor-default truncate" tabIndex={0}>
        {text}
      </span>
    </Tooltip>
  );
}

function HeaderCell({
  header,
  mapping,
  onChangeMapping,
}: {
  header: string;
  mapping: ColumnMapping;
  onChangeMapping: (m: ColumnMapping) => void;
}) {
  const [open, setOpen] = useState(false);
  const roles = rolesForColumn(mapping, header);
  const pick = (role: ColumnRole | null) => {
    onChangeMapping(assignColumnRole(mapping, header, role));
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex w-full flex-col items-start gap-1 rounded-lg px-1.5 py-1 text-left hover:bg-surface focus-visible:outline-2 focus-visible:outline-violet-600"
          aria-label={`Column ${header}: ${roles.length ? roles.map((r) => COLUMN_ROLE_LABELS[r]).join(", ") : "not used"}. Change`}
        >
          <span className="whitespace-pre text-[12px] font-semibold text-foreground">{header}</span>
          {roles.length > 0 && (
            <span className="flex flex-wrap gap-1">
              {roles.map((r) => (
                <span key={r} className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${ROLE_TAG[r]}`}>
                  {COLUMN_ROLE_LABELS[r]}
                </span>
              ))}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-1.5">
        <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-muted uppercase">Use as…</p>
        <div className="flex flex-col" role="menu">
          {MAPPING_COLUMN_KEYS.map((role) => {
            const active = roles.includes(role);
            const elsewhere = !active && mapping[role] ? mapping[role] : null;
            return (
              <button
                key={role}
                type="button"
                role="menuitemcheckbox"
                aria-checked={active}
                onClick={() => pick(role)}
                className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-foreground hover:bg-canvas"
              >
                <span className="flex min-w-0 flex-col">
                  <span>{COLUMN_ROLE_LABELS[role]}</span>
                  {elsewhere && <span className="truncate text-[11px] text-muted">now: {elsewhere.trim() || elsewhere}</span>}
                </span>
                {active && <CheckIcon />}
              </button>
            );
          })}
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            onClick={() => pick(null)}
            className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-canvas"
          >
            Not used
            {roles.length === 0 && <CheckIcon />}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// The raw file as it is: every column with the file's own header names, the
// first rows, and which role each column plays. Clicking a header changes
// that role; the selects below read the same mapping, so both stay in sync.
export function FilePreview({
  headers,
  rows,
  mapping,
  onChangeMapping,
}: {
  headers: string[];
  rows: ParsedRow[];
  mapping: ColumnMapping;
  onChangeMapping: (m: ColumnMapping) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, headers.length]);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[13px] font-medium text-muted">Your file — click a column name to choose what it is</h3>
        <span className="text-[12px] text-muted tabular-nums">
          {headers.length} column{headers.length === 1 ? "" : "s"} · {rows.length} row{rows.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="relative min-w-0 max-w-full">
        <div
          ref={scroller}
          onScroll={measure}
          className="max-h-[24rem] overflow-auto rounded-2xl border border-border"
          data-testid="file-preview"
        >
          <table className="text-left text-[12.5px]">
            <thead>
              <tr>
                {headers.map((h) => (
                  <th
                    key={h}
                    scope="col"
                    className="sticky top-0 z-10 min-w-[7rem] border-b border-border bg-canvas px-1.5 py-1.5 align-top font-normal"
                  >
                    <HeaderCell header={h} mapping={mapping} onChangeMapping={onChangeMapping} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, PREVIEW_ROWS).map((r, i) => (
                <tr key={i} className="border-b border-border last:border-0">
                  {headers.map((h) => (
                    <td
                      key={h}
                      className={`whitespace-nowrap px-3 py-2 ${rolesForColumn(mapping, h).length ? "text-foreground" : "text-muted"}`}
                    >
                      <Cell value={r[h] ?? ""} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edges.left && (
          <div className="pointer-events-none absolute inset-y-px left-px w-8 rounded-l-2xl bg-gradient-to-r from-surface to-transparent" />
        )}
        {edges.right && (
          <div className="pointer-events-none absolute inset-y-px right-px w-10 rounded-r-2xl bg-gradient-to-l from-surface to-transparent" />
        )}
      </div>
      {edges.right && <p className="text-[11.5px] text-muted">Scroll sideways to see all columns.</p>}
    </div>
  );
}
