"use client";

import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Select, SelectItem } from "@/components/ui/select";
import { FilterChip } from "@/components/ui/pill";
import { Button } from "@/components/ui/button";
import {
  distinctValues,
  guessDecimalSeparator,
  guessExpenseValue,
  mapRows,
  splitMappedRows,
  type ColumnMapping,
  type ParsedRow,
} from "@/lib/csv";
import type { ImportRow, RejectedRow } from "@/lib/import-matching";
import type { DecimalSeparator } from "@/lib/supabase/database.types";

const UNSET = "__unset__";

const FIELDS: { key: keyof ColumnMapping; label: string; required: boolean }[] = [
  { key: "date", label: "Date", required: true },
  { key: "amount", label: "Amount", required: true },
  { key: "recipient", label: "Recipient", required: false },
  { key: "description", label: "Description", required: false },
  { key: "counterpartyIban", label: "Counterparty account", required: false },
  { key: "reference", label: "Bank reference", required: false },
];

type Props = {
  headers: string[];
  rows: ParsedRow[];
  mapping: ColumnMapping;
  onChangeMapping: (mapping: ColumnMapping) => void;
  timezone: string;
  defaultDecimalSeparator: DecimalSeparator | null;
  onBack: () => void;
  onConfirm: (
    validRows: ImportRow[],
    rejected: RejectedRow[],
    decimalSeparator: DecimalSeparator,
    expenseValue: string | null,
  ) => void;
  notice?: string | null;
  submitError: string | null;
};

export function MappingStep({
  headers,
  rows,
  mapping,
  onChangeMapping,
  timezone,
  defaultDecimalSeparator,
  onBack,
  onConfirm,
  notice = null,
  submitError,
}: Props) {
  const [decimalSeparator, setDecimalSeparator] = useState<DecimalSeparator>(() => {
    const samples = mapping.amount ? rows.map((r) => r[mapping.amount!]) : [];
    return guessDecimalSeparator(samples) ?? defaultDecimalSeparator ?? "period";
  });

  const [expenseValue, setExpenseValue] = useState<string | null>(() =>
    mapping.sign ? guessExpenseValue(distinctValues(rows, mapping.sign)) : null,
  );

  // Re-guess whenever the user picks a *different* sign column — the
  // previous expense value wouldn't apply to a new column's values anyway.
  // Adjusted during render (React's recommended pattern for state that
  // depends on a prop change) rather than in an effect, which would cause
  // an extra render pass.
  const [prevSignColumn, setPrevSignColumn] = useState(mapping.sign);
  if (mapping.sign !== prevSignColumn) {
    setPrevSignColumn(mapping.sign);
    setExpenseValue(mapping.sign ? guessExpenseValue(distinctValues(rows, mapping.sign)) : null);
  }

  const signValues = mapping.sign ? distinctValues(rows, mapping.sign) : [];

  const mapped = useMemo(
    () => mapRows(rows, mapping, { decimalSeparator, timezone, expenseValue }),
    [rows, mapping, decimalSeparator, timezone, expenseValue],
  );
  const { rows: validRows, rejected } = useMemo(() => splitMappedRows(mapped, mapping), [mapped, mapping]);
  const canConfirm = mapping.date !== null && mapping.amount !== null && validRows.length > 0;
  // A bank that exports unsigned amounts plus a debit/credit column looks
  // fine until every amount imports as income — flag it before that happens.
  const allPositive =
    !mapping.sign && validRows.length >= 5 && validRows.every((r) => r.amount > 0);

  return (
    <Card className="flex flex-col gap-6">
      <div>
        <h2 className="text-[15px] font-semibold text-ink">Map your columns</h2>
        <p className="mt-1 text-[13px] text-muted">
          We matched what we could — double check before importing.
        </p>
      </div>

      {notice && (
        <p className="rounded-xl border border-border bg-canvas px-4 py-3 text-[13px] text-foreground" role="status">
          {notice}
        </p>
      )}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {FIELDS.map((f) => (
          <Select
            key={f.key}
            label={f.required ? f.label : `${f.label} (optional)`}
            value={mapping[f.key] ?? UNSET}
            onValueChange={(value) =>
              onChangeMapping({ ...mapping, [f.key]: value === UNSET ? null : value })
            }
          >
            <SelectItem value={UNSET}>{f.required ? "Select column" : "None"}</SelectItem>
            {headers.map((h) => (
              <SelectItem key={h} value={h}>
                {h}
              </SelectItem>
            ))}
          </Select>
        ))}
      </div>

      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-canvas p-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-muted">Amount format</span>
          <div className="flex gap-2">
            <FilterChip
              active={decimalSeparator === "period"}
              onClick={() => setDecimalSeparator("period")}
            >
              1,234.56
            </FilterChip>
            <FilterChip
              active={decimalSeparator === "comma"}
              onClick={() => setDecimalSeparator("comma")}
            >
              1.234,56
            </FilterChip>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-2 sm:max-w-xs">
          <Select
            label="Debit/credit column (optional)"
            value={mapping.sign ?? UNSET}
            onValueChange={(value) =>
              onChangeMapping({ ...mapping, sign: value === UNSET ? null : value })
            }
          >
            <SelectItem value={UNSET}>None — use amount&apos;s own sign</SelectItem>
            {headers.map((h) => (
              <SelectItem key={h} value={h}>
                {h}
              </SelectItem>
            ))}
          </Select>

          {mapping.sign && (
            <Select
              label="Which value means money out?"
              value={expenseValue ?? UNSET}
              onValueChange={(value) => setExpenseValue(value === UNSET ? null : value)}
            >
              <SelectItem value={UNSET}>Select value</SelectItem>
              {signValues.map((v) => (
                <SelectItem key={v} value={v}>
                  {v}
                </SelectItem>
              ))}
            </Select>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-border">
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className="border-b border-border bg-canvas">
              {headers.map((h) => (
                <th key={h} className="whitespace-nowrap px-3 py-2 font-medium text-muted">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 5).map((row, i) => (
              <tr key={i} className="border-b border-border last:border-0">
                {headers.map((h) => (
                  <td key={h} className="whitespace-nowrap px-3 py-2 text-foreground">
                    {row[h]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-[13px] text-muted">
        {rows.length} row{rows.length === 1 ? "" : "s"} in file · {validRows.length} ready to review
        {rejected.length > 0 && (
          <>
            {" "}
            · <span className="font-medium text-danger">{rejected.length} can&apos;t be read</span>
          </>
        )}
      </p>

      {allPositive && (
        <p className="rounded-xl border border-danger bg-surface px-4 py-3 text-[13px] text-danger" role="alert">
          Every amount in this file is positive, so everything would import as income. If your bank uses a
          separate debit/credit column, choose it above.
        </p>
      )}

      {rejected.length > 0 && (
        <div className="rounded-xl border border-danger bg-surface px-4 py-3 text-[13px] text-danger" role="alert">
          <p className="font-medium">
            {rejected.length} row{rejected.length === 1 ? "" : "s"} can&apos;t be imported with this mapping:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {rejected.slice(0, 5).map((r) => (
              <li key={r.rowNumber}>
                Row {r.rowNumber}: {r.reason}
              </li>
            ))}
          </ul>
          {rejected.length > 5 && <p className="mt-1">…and {rejected.length - 5} more (all listed on the next step).</p>}
        </div>
      )}

      {submitError && (
        <p className="text-sm text-danger" role="alert">
          {submitError}
        </p>
      )}

      <div className="flex items-center justify-between">
        <Button variant="ghost" type="button" onClick={onBack}>
          Back
        </Button>
        <Button
          type="button"
          disabled={!canConfirm}
          onClick={() =>
            onConfirm(validRows, rejected, decimalSeparator, expenseValue)
          }
        >
          Review {validRows.length} transaction{validRows.length === 1 ? "" : "s"}
        </Button>
      </div>
    </Card>
  );
}
