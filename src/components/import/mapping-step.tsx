"use client";

import { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Select, SelectItem } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FilePreview } from "./file-preview";
import { mapRows, splitMappedRows, type ColumnMapping, type ParsedRow } from "@/lib/csv";
import {
  DATE_FORMAT_CANDIDATES,
  DECIMAL_OPTIONS,
  THOUSANDS_OPTIONS,
  checkAmountColumn,
  checkDateColumn,
  describeDateFormat,
  detectAmountFormat,
  detectDateFormat,
  detectForeignCurrency,
  normalizeDateFormat,
  distinctSignValues,
  guessExpenseValue,
  parseDateCell,
  signWarning,
  validateDatePattern,
  type ParseSettings,
} from "@/lib/import-parsing";
import type { ImportRow, RejectedRow } from "@/lib/import-matching";
import type { DecimalSeparator, ThousandsSeparator } from "@/lib/supabase/database.types";

const UNSET = "__unset__";
const CUSTOM = "__custom__";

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
  // Formats resolved for this file (saved, detected, or undecided = null).
  initialSettings: ParseSettings;
  onBack: () => void;
  onConfirm: (validRows: ImportRow[], rejected: RejectedRow[], settings: ParseSettings) => void;
  notice?: string | null;
  submitError: string | null;
};

function longDate(iso: string): string {
  const d = new Date(0);
  d.setUTCFullYear(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  // Always day-month-name-year: a preview that is itself ambiguous proves nothing.
  const date = d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return iso.slice(11, 19) === "00:00:00" ? date : `${date} ${iso.slice(11, 16)}`;
}

function dateSelectionFor(format: string | null): { sel: string; custom: string } {
  if (!format) return { sel: "", custom: "" };
  const f = normalizeDateFormat(format);
  return DATE_FORMAT_CANDIDATES.some((c) => c.pattern === f) ? { sel: f, custom: "" } : { sel: CUSTOM, custom: f };
}

function Problem({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-xl border border-danger bg-surface px-3 py-2 text-[12.5px] text-danger" role="alert">
      {children}
    </p>
  );
}

export function MappingStep({
  headers,
  rows,
  mapping,
  onChangeMapping,
  initialSettings,
  onBack,
  onConfirm,
  notice = null,
  submitError,
}: Props) {
  const initialDate = dateSelectionFor(initialSettings.dateFormat);
  const [dateSel, setDateSel] = useState(initialDate.sel);
  const [customDate, setCustomDate] = useState(initialDate.custom);
  const [decimal, setDecimal] = useState<DecimalSeparator | "">(initialSettings.amountFormat?.decimal ?? "");
  const [thousands, setThousands] = useState<ThousandsSeparator | "">(initialSettings.amountFormat?.thousands ?? "");
  const [expenseValue, setExpenseValue] = useState<string | null>(initialSettings.expenseValue);
  const [invertSign, setInvertSign] = useState(initialSettings.invertSign);
  const [acceptRejects, setAcceptRejects] = useState(false);

  const dateValues = useMemo(() => (mapping.date ? rows.map((r) => r[mapping.date!]) : []), [rows, mapping.date]);
  const amountValues = useMemo(() => (mapping.amount ? rows.map((r) => r[mapping.amount!]) : []), [rows, mapping.amount]);
  const signValues = useMemo(() => (mapping.sign ? distinctSignValues(rows.map((r) => r[mapping.sign!])) : []), [rows, mapping.sign]);
  const dateDetection = useMemo(() => detectDateFormat(dateValues), [dateValues]);
  const amountDetection = useMemo(() => detectAmountFormat(amountValues), [amountValues]);

  // Picking a different column starts detection over for that column —
  // adjusted during render (React's pattern for state derived from a prop
  // change) rather than in an effect.
  const [prevDateCol, setPrevDateCol] = useState(mapping.date);
  if (mapping.date !== prevDateCol) {
    setPrevDateCol(mapping.date);
    const next = dateSelectionFor(dateDetection.status === "detected" ? dateDetection.pattern : null);
    setDateSel(next.sel);
    setCustomDate(next.custom);
  }
  const [prevAmountCol, setPrevAmountCol] = useState(mapping.amount);
  if (mapping.amount !== prevAmountCol) {
    setPrevAmountCol(mapping.amount);
    if (amountDetection.status === "detected") {
      setDecimal(amountDetection.format.decimal);
      setThousands(amountDetection.format.thousands);
    } else {
      setDecimal("");
      setThousands("");
    }
  }
  const [prevSignCol, setPrevSignCol] = useState(mapping.sign);
  if (mapping.sign !== prevSignCol) {
    setPrevSignCol(mapping.sign);
    setExpenseValue(mapping.sign ? guessExpenseValue(signValues) : null);
  }

  const customError = dateSel === CUSTOM ? validateDatePattern(customDate) : null;
  const dateFormat = dateSel === "" ? null : dateSel === CUSTOM ? (customError ? null : customDate) : dateSel;

  const settings: ParseSettings = useMemo(
    () => ({
      dateFormat,
      amountFormat: decimal ? { decimal, thousands: thousands || "none" } : null,
      expenseValue: mapping.sign ? expenseValue : null,
      invertSign,
    }),
    [dateFormat, decimal, thousands, expenseValue, invertSign, mapping.sign],
  );
  const { amountFormat } = settings;

  const mapped = useMemo(() => mapRows(rows, mapping, settings), [rows, mapping, settings]);
  const { rows: validRows, rejected } = useMemo(() => splitMappedRows(mapped, mapping), [mapped, mapping]);

  const dateCheck = dateFormat && mapping.date ? checkDateColumn(dateValues, dateFormat) : null;
  const amountCheck = amountFormat && mapping.amount ? checkAmountColumn(amountValues, amountFormat) : null;
  const signProblem = signWarning(
    validRows.map((r) => r.amount),
    !!mapping.sign && expenseValue !== null,
  );

  const needsDateChoice = mapping.date !== null && dateFormat === null;
  const needsAmountChoice = mapping.amount !== null && amountFormat === null;
  // Until the formats are chosen every row "fails" only because nothing can
  // be read yet — that's a pending question, not a list of rejects.
  const missingColumns = mapping.date === null || mapping.amount === null;
  const awaitingFormats = needsDateChoice || needsAmountChoice || missingColumns;
  const rejectsBlock = !awaitingFormats && rejected.length > 0 && !acceptRejects;
  const canConfirm =
    mapping.date !== null && mapping.amount !== null && !needsDateChoice && !needsAmountChoice && validRows.length > 0 && !rejectsBlock;

  const blockers: string[] = [];
  if (mapping.date === null) blockers.push("choose the date column");
  if (mapping.amount === null) blockers.push("choose the amount column");
  if (needsDateChoice) blockers.push("choose the date format");
  if (needsAmountChoice) blockers.push("choose the number format");
  if (rejectsBlock) blockers.push("fix the rejected rows or tick “continue without them”");

  const ambiguousDateExamples =
    dateDetection.status === "ambiguous" && dateDetection.example
      ? dateDetection.candidates
          .map((c) => {
            const p = parseDateCell(dateDetection.example!, c);
            return p.ok ? `${longDate(p.iso)} (${describeDateFormat(c)})` : null;
          })
          .filter(Boolean)
          .join(" or ")
      : null;

  // "5/31/2026 → 31 May 2026": the detected reading applied to the value that shows it.
  const detectedExample = (() => {
    if (dateDetection.status !== "detected" || !dateDetection.example) return null;
    const p = parseDateCell(dateDetection.example, dateDetection.pattern);
    return p.ok ? `${dateDetection.example} → ${longDate(p.iso)}` : null;
  })();
  const currencyWarning = useMemo(() => detectForeignCurrency(headers, rows), [headers, rows]);

  return (
    <Card className="flex min-w-0 flex-col gap-6">
      <div>
        <h2 className="text-[15px] font-semibold text-ink">Map your columns</h2>
        <p className="mt-1 text-[13px] text-muted">
          We matched what we could — check the columns and the formats below, and fix anything that&apos;s off.
        </p>
      </div>

      {notice && (
        <p className="rounded-xl border border-border bg-canvas px-4 py-3 text-[13px] text-foreground" role="status">
          {notice}
        </p>
      )}

      <FilePreview headers={headers} rows={rows} mapping={mapping} onChangeMapping={onChangeMapping} />

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {FIELDS.map((f) => (
          <Select
            key={f.key}
            label={f.required ? f.label : `${f.label} (optional)`}
            value={mapping[f.key] ?? UNSET}
            onValueChange={(value) => onChangeMapping({ ...mapping, [f.key]: value === UNSET ? null : value })}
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

      {(mapping.date === null || mapping.amount === null) && (
        <p className="rounded-xl border border-border bg-canvas px-4 py-3 text-[13px] text-foreground" role="status">
          {mapping.amount === null && mapping.date === null
            ? "No date or amount column could be found automatically. Choose them above."
            : mapping.amount === null
              ? "No column in this file looks like an amount (a column where nearly every row is a number). Choose the amount column above."
              : "No date column could be found automatically. Choose it above."}
        </p>
      )}

      {currencyWarning && (
        <p className="rounded-xl border border-amber bg-surface px-4 py-3 text-[13px] text-foreground" role="alert">
          <span className="font-medium">Not all amounts are in EUR.</span> {currencyWarning.other} of{" "}
          {currencyWarning.total} rows have a different currency in “{currencyWarning.column}” (
          {currencyWarning.currencies.join(", ")}). Amounts are imported as they are and are not converted.
        </p>
      )}

      {/* Date format */}
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-canvas p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Date format"
            placeholder="Choose a format…"
            value={dateSel}
            onValueChange={(v) => {
              setDateSel(v);
              setAcceptRejects(false);
            }}
          >
            {DATE_FORMAT_CANDIDATES.map((c) => (
              <SelectItem key={c.pattern} value={c.pattern}>
                {c.label}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM}>Custom format…</SelectItem>
          </Select>
          {dateSel === CUSTOM && (
            <Input
              id="custom-date-format"
              label="Custom pattern"
              value={customDate}
              placeholder="YYYYMMDD HH:mm"
              onChange={(e) => setCustomDate(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          )}
        </div>

        {dateSel === CUSTOM && (
          <p className="text-[12px] text-muted">
            Tokens: DD or D day · MM or M month (both read 1 or 2 digits) · YYYY or YY year · HH hours · mm minutes ·
            ss seconds. Anything else is matched literally, e.g. DD-MM-YYYY or YYYYMMDD HH:mm.
          </p>
        )}
        {customError && <Problem>{customError}</Problem>}

        {mapping.date && dateDetection.status === "detected" && dateSel === dateDetection.pattern && (
          <p className="text-[12px] text-muted">
            <span className="font-medium text-foreground">
              {describeDateFormat(dateDetection.pattern)}
              {detectedExample ? ` (${detectedExample})` : ""}
            </span>
            {" — detected from the values: "}
            {dateDetection.why}.
          </p>
        )}
        {mapping.date && dateDetection.status === "ambiguous" && dateSel === "" && (
          <Problem>
            These dates can be read more than one way, and the order of the rows doesn&apos;t settle it
            {dateDetection.example && ambiguousDateExamples
              ? `: “${dateDetection.example}” is ${ambiguousDateExamples}`
              : ""}
            . Choose the right format above.
          </Problem>
        )}
        {mapping.date && dateDetection.status === "none" && dateSel === "" && (
          <Problem>
            No standard format reads every date in this file
            {dateDetection.bestFit
              ? ` (closest: ${describeDateFormat(dateDetection.bestFit.pattern)}, ${dateDetection.bestFit.matched} of ${dateDetection.bestFit.total})`
              : ""}
            . Pick a format or enter a custom pattern.
          </Problem>
        )}
        {dateCheck && dateCheck.failures.length > 0 && (
          <Problem>
            {dateCheck.failures.length} of {dateCheck.total} dates do not match {describeDateFormat(dateFormat!)}, for
            example{" "}
            {dateCheck.failures
              .slice(0, 3)
              .map((f) => `“${f.value}” (row ${f.index + 1})`)
              .join(", ")}
            . Those rows will be rejected unless you change the format.
          </Problem>
        )}
      </div>

      {/* Amount format and sign */}
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-canvas p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Decimal separator"
            placeholder="Choose…"
            value={decimal}
            onValueChange={(v) => {
              setDecimal(v as DecimalSeparator);
              if (!thousands) setThousands("none");
              setAcceptRejects(false);
            }}
          >
            {DECIMAL_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </Select>
          <Select
            label="Thousands separator"
            placeholder="Choose…"
            value={thousands}
            onValueChange={(v) => {
              setThousands(v as ThousandsSeparator);
              setAcceptRejects(false);
            }}
          >
            {THOUSANDS_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </Select>
        </div>

        {mapping.amount && amountDetection.status === "detected" && decimal === amountDetection.format.decimal && (
          <p className="text-[12px] text-muted">
            {amountDetection.usesSeparators
              ? "Detected from all amounts in the file."
              : "This file only has whole numbers, so the separators can't be learned from it — they don't affect this import."}
          </p>
        )}
        {mapping.amount && amountDetection.status === "ambiguous" && !decimal && (
          <Problem>
            The amounts can be read more than one way:{" "}
            {amountDetection.readings.map((r) => `“${r.example.raw}” as ${r.example.value}`).join(" or ")}. Choose the
            separators above.
          </Problem>
        )}
        {mapping.amount && amountDetection.status === "none" && !decimal && (
          <Problem>The amounts don&apos;t follow one number format. Choose the separators above.</Problem>
        )}
        {amountCheck && amountCheck.failures.length > 0 && (
          <Problem>
            {amountCheck.failures.length} of {amountCheck.total} amounts do not match this number format, for
            example{" "}
            {amountCheck.failures
              .slice(0, 3)
              .map((f) => `“${f.value}” (row ${f.index + 1})`)
              .join(", ")}
            . Those rows will be rejected unless you change the format.
          </Problem>
        )}

        <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
          <Select
            label="Debit/credit column (optional)"
            value={mapping.sign ?? UNSET}
            onValueChange={(value) => onChangeMapping({ ...mapping, sign: value === UNSET ? null : value })}
          >
            <SelectItem value={UNSET}>None — amounts carry their own sign</SelectItem>
            {headers.map((h) => (
              <SelectItem key={h} value={h}>
                {h}
              </SelectItem>
            ))}
          </Select>

          {mapping.sign ? (
            <Select
              label="Which value means money out?"
              placeholder="Select value"
              value={expenseValue ?? ""}
              onValueChange={(value) => setExpenseValue(value)}
            >
              {signValues.map((v) => (
                <SelectItem key={v} value={v}>
                  {v}
                </SelectItem>
              ))}
            </Select>
          ) : (
            <div />
          )}
        </div>

        <label className="flex items-center gap-2 text-[13px] text-foreground">
          <input
            type="checkbox"
            checked={invertSign}
            onChange={(e) => setInvertSign(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border accent-[var(--violet-600)]"
          />
          Flip all signs (money out is positive in this file)
        </label>

        {signProblem && <Problem>{signProblem}</Problem>}
      </div>

      {/* Live preview of the first five rows */}
      <div className="flex flex-col gap-2">
        <h3 className="text-[13px] font-medium text-muted">Preview — first 5 rows as they will be read</h3>
        <div className="overflow-x-auto rounded-2xl border border-border">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-border bg-canvas text-[11px] font-medium tracking-wide text-muted uppercase">
                <th className="px-3 py-2">Row</th>
                <th className="px-3 py-2">Date</th>
                <th className="px-3 py-2">Amount</th>
                <th className="px-3 py-2">Recipient</th>
              </tr>
            </thead>
            <tbody>
              {mapped.slice(0, 5).map((m, i) => {
                const rawDate = mapping.date ? (m.raw[mapping.date] ?? "") : "";
                const rawAmount = mapping.amount ? (m.raw[mapping.amount] ?? "") : "";
                return (
                  <tr key={i} className="border-b border-border last:border-0">
                    <td className="px-3 py-2 text-muted">{i + 1}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className="text-muted">{rawDate.trim() || "—"}</span>
                      <span className="text-muted-2"> → </span>
                      {m.date ? <span className="text-foreground">{longDate(m.date)}</span> : <span className="text-danger">not read</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                      <span className="text-muted">{rawAmount.trim() || "—"}</span>
                      <span className="text-muted-2"> → </span>
                      {m.amount !== null ? (
                        <span className="text-foreground">{m.amount.toFixed(2)}</span>
                      ) : (
                        <span className="text-danger">not read</span>
                      )}
                    </td>
                    <td className="max-w-[16rem] truncate px-3 py-2 text-foreground">{m.recipient || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <p className="text-[13px] text-muted">
        {awaitingFormats
          ? `${rows.length} row${rows.length === 1 ? "" : "s"} in file · choose the formats above to read them`
          : `${rows.length} row${rows.length === 1 ? "" : "s"} in file · ${validRows.length} read successfully`}
        {!awaitingFormats && rejected.length > 0 && (
          <>
            {" "}
            · <span className="font-medium text-danger">{rejected.length} cannot be read</span>
          </>
        )}
      </p>

      {!awaitingFormats && rejected.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-danger bg-surface px-4 py-3 text-[13px] text-danger" role="alert">
          <p className="font-medium">
            {rejected.length} row{rejected.length === 1 ? "" : "s"} cannot be imported with these settings:
          </p>
          <ul className="list-disc pl-5">
            {rejected.slice(0, 5).map((r) => (
              <li key={r.rowNumber}>
                Row {r.rowNumber}: {r.reason}
              </li>
            ))}
          </ul>
          {rejected.length > 5 && <p>…and {rejected.length - 5} more (all listed on the next step).</p>}
          <label className="mt-1 flex items-center gap-2 text-foreground">
            <input
              type="checkbox"
              checked={acceptRejects}
              onChange={(e) => setAcceptRejects(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-border accent-[var(--violet-600)]"
            />
            Continue without these {rejected.length} row{rejected.length === 1 ? "" : "s"} — they will not be imported
            and stay listed as rejected
          </label>
        </div>
      )}

      {submitError && (
        <p className="text-sm text-danger" role="alert">
          {submitError}
        </p>
      )}

      <div className="flex items-center justify-between gap-4">
        <Button variant="ghost" type="button" onClick={onBack}>
          Back
        </Button>
        <div className="flex items-center gap-3">
          {!canConfirm && blockers.length > 0 && <span className="text-[12px] text-muted">First: {blockers.join(" and ")}.</span>}
          <Button type="button" disabled={!canConfirm} onClick={() => onConfirm(validRows, rejected, settings)}>
            Review {validRows.length} transaction{validRows.length === 1 ? "" : "s"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
