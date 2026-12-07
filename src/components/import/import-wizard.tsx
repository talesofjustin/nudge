"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Papa from "papaparse";
import { Card } from "@/components/ui/card";
import { StepIndicator, type Step } from "@/components/import/step-indicator";
import { AccountStep } from "@/components/import/account-step";
import { UploadStep } from "@/components/import/upload-step";
import { MappingStep } from "@/components/import/mapping-step";
import { ReviewStep } from "@/components/import/review-step";
import { DoneStep } from "@/components/import/done-step";
import { ProcessingIndicator } from "@/components/import/processing-indicator";
import type { BookInfo } from "@/components/transactions/book-picker";
import { guessColumnMapping, mapRows, splitMappedRows, type ColumnMapping, type ParsedRow } from "@/lib/csv";
import {
  importTransactions,
  saveColumnMapping,
  type ImportAccountOption,
} from "@/app/(app)/import/actions";
import type { ImportRow, ImportSubmitRow, RejectedRow } from "@/lib/import-matching";
import { upsertUserSettings, type UserSettings } from "@/lib/user-settings";
import { resolveParseSettings, savedFormatFields, type ParseSettings } from "@/lib/import-parsing";

const EMPTY_SETTINGS: ParseSettings = { dateFormat: null, amountFormat: null, expenseValue: null, invertSign: false };

const EMPTY_MAPPING: ColumnMapping = {
  date: null,
  amount: null,
  recipient: null,
  description: null,
  sign: null,
  counterpartyIban: null,
  reference: null,
};

export function ImportWizard({
  accounts,
  books,
  settings,
}: {
  accounts: ImportAccountOption[];
  books: BookInfo[];
  settings: UserSettings;
}) {
  const router = useRouter();

  const [step, setStep] = useState<Step>("account");
  const [accountId, setAccountId] = useState<string | null>(accounts[0]?.id ?? null);
  const selectedAccount = accounts.find((a) => a.id === accountId) ?? null;

  const [reading, setReading] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>(EMPTY_MAPPING);
  const [fileName, setFileName] = useState<string | null>(null);
  const [showMappingUi, setShowMappingUi] = useState(false);
  const [usedSavedMapping, setUsedSavedMapping] = useState(false);

  const [parsedTotal, setParsedTotal] = useState(0);
  const [parseSettings, setParseSettings] = useState<ParseSettings>(EMPTY_SETTINGS);
  const [mappingNotice, setMappingNotice] = useState<string | null>(null);

  const [pendingRows, setPendingRows] = useState<ImportRow[]>([]);
  const [pendingRejected, setPendingRejected] = useState<RejectedRow[]>([]);
  const [usedMapping, setUsedMapping] = useState<ColumnMapping | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    count: number;
    accountName: string;
    skippedCount: number;
    alreadyImportedCount: number;
    deselectedCount: number;
    rejectedCount: number;
    statementStartDate: string | null;
    statementEndDate: string | null;
  } | null>(null);

  const [timezone] = useState(
    () => settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
  );

  useEffect(() => {
    if (settings.timezone) return;
    void upsertUserSettings({ timezone });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleFile(file: File) {
    setReading(true);
    setParseError(null);
    setFileName(file.name || null);

    Papa.parse<ParsedRow>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        setReading(false);
        if (results.data.length === 0) {
          setParseError("This file doesn't contain any rows.");
          return;
        }
        const fields = results.meta.fields ?? [];
        setParsedRows(results.data);
        setHeaders(fields);

        setParsedTotal(results.data.length);
        setMappingNotice(null);

        const saved = selectedAccount?.columnMapping;
        const guessed = guessColumnMapping(fields);
        // A mapping saved for this account may not fit this file (a different
        // bank's export, renamed columns). Applying it anyway would reject
        // every row, so fall back to the mapping step and say why.
        const missingColumns = saved
          ? [saved.date, saved.amount, saved.recipient, saved.description, saved.sign, saved.counterpartyIban, saved.reference]
              .filter((c): c is string => !!c && !fields.includes(c))
          : [];

        const columns: ColumnMapping =
          saved && missingColumns.length === 0
            ? {
                date: saved.date,
                amount: saved.amount,
                recipient: saved.recipient,
                description: saved.description,
                sign: saved.sign,
                counterpartyIban: saved.counterpartyIban,
                // Mappings saved before references existed have no key at all.
                reference: saved.reference === undefined ? guessed.reference : saved.reference,
              }
            : guessed;

        // Formats are decided for THIS file from its whole date/amount/sign
        // columns; a saved format is kept only if it fits every value.
        const resolution = resolveParseSettings({
          dateValues: columns.date ? results.data.map((r) => r[columns.date!]) : [],
          amountValues: columns.amount ? results.data.map((r) => r[columns.amount!]) : [],
          signValues: columns.sign ? results.data.map((r) => r[columns.sign!]) : null,
          saved: saved && missingColumns.length === 0 ? saved : null,
        });
        setParseSettings(resolution.settings);

        if (saved && missingColumns.length === 0 && resolution.problems.length === 0) {
          const mapped = mapRows(results.data, columns, resolution.settings);
          const split = splitMappedRows(mapped, columns);
          setPendingRows(split.rows);
          setPendingRejected(split.rejected);
          setUsedSavedMapping(true);
          setUsedMapping(columns);
          setStep("review");
          // Remember formats a pre-detection mapping didn't have yet.
          if (saved.dateFormat === undefined || saved.thousandsSeparator === undefined) {
            void saveColumnMapping(accountId!, { ...columns, ...savedFormatFields(resolution.settings) });
          }
        } else {
          if (saved && missingColumns.length > 0) {
            setMappingNotice(
              `This account's saved column mapping doesn't match this file (missing: ${missingColumns.join(", ")}). Check the mapping below.`,
            );
          } else if (resolution.problems.length > 0) {
            setMappingNotice(`${resolution.problems.join(" ")} Check the formats below.`);
          }
          setMapping(columns);
          setShowMappingUi(true);
        }
      },
      error: (err) => {
        setReading(false);
        setParseError(err.message || "Could not read this file.");
      },
    });
  }

  async function handleMappingConfirm(
    validRows: ImportRow[],
    rejected: RejectedRow[],
    confirmed: ParseSettings,
  ) {
    setParseSettings(confirmed);
    if (accountId) {
      void saveColumnMapping(accountId, { ...mapping, ...savedFormatFields(confirmed) });
    }
    setPendingRows(validRows);
    setPendingRejected(rejected);
    setUsedSavedMapping(false);
    setUsedMapping(mapping);
    setShowMappingUi(false);
    setStep("review");
  }

  function handleEditMapping() {
    setMapping(usedMapping ?? mapping);
    setShowMappingUi(true);
    setStep("upload");
  }

  async function handleFinalConfirm(submitRows: ImportSubmitRow[], bookOverrides: Record<string, string>) {
    if (!accountId) return;
    setSubmitting(true);
    setSubmitError(null);
    let res: Awaited<ReturnType<typeof importTransactions>>;
    try {
      res = await importTransactions(accountId, submitRows, fileName, pendingRejected.length, bookOverrides);
    } catch (err) {
      // A rejected server action (timeout, network drop) never reaches the
      // action's own error handling — surface it instead of silently
      // returning to the review step.
      console.error("[import] action rejected:", err);
      setSubmitting(false);
      setSubmitError(
        "The import request didn't complete (it may have timed out). Some rows may have been written — retrying is safe, rows already imported are skipped.",
      );
      return;
    }
    setSubmitting(false);

    if (!res.success) {
      setSubmitError(res.error);
      return;
    }

    setResult({
      count: res.count,
      accountName: res.accountName,
      skippedCount: res.skippedCount,
      alreadyImportedCount: res.alreadyImportedCount,
      deselectedCount: res.deselectedCount,
      rejectedCount: res.rejectedCount,
      statementStartDate: res.statementStartDate,
      statementEndDate: res.statementEndDate,
    });
    setStep("done");
    router.refresh();
  }

  function handleImportAnother() {
    setParsedRows([]);
    setHeaders([]);
    setMapping(EMPTY_MAPPING);
    setFileName(null);
    setShowMappingUi(false);
    setUsedSavedMapping(false);
    setPendingRows([]);
    setPendingRejected([]);
    setParsedTotal(0);
    setMappingNotice(null);
    setSubmitError(null);
    setResult(null);
    setStep("account");
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="px-6">
        <StepIndicator step={step} />
      </div>

      {submitting ? (
        <Card>
          <ProcessingIndicator variant="importing" />
        </Card>
      ) : (
        <>
          {step === "account" && (
            <AccountStep
              accounts={accounts}
              selectedId={accountId}
              onSelect={setAccountId}
              onAccountAdded={setAccountId}
              onNext={() => setStep("upload")}
            />
          )}

          {step === "upload" && !showMappingUi && (
            <UploadStep onFile={handleFile} reading={reading} error={parseError} />
          )}

          {step === "upload" && showMappingUi && (
            <MappingStep
              headers={headers}
              rows={parsedRows}
              mapping={mapping}
              onChangeMapping={setMapping}
              initialSettings={parseSettings}
              onBack={() => {
                setShowMappingUi(false);
                setStep("account");
              }}
              onConfirm={handleMappingConfirm}
              notice={mappingNotice}
              submitError={submitError}
            />
          )}

          {step === "review" && (
            <ReviewStep
              rows={pendingRows}
              rejected={pendingRejected}
              parsedTotal={parsedTotal}
              accountId={accountId!}
              books={books}
              mapping={usedMapping}
              onEditMapping={handleEditMapping}
              onBack={() => {
                setStep("upload");
                if (!usedSavedMapping) setShowMappingUi(true);
              }}
              onConfirm={handleFinalConfirm}
              submitError={submitError}
            />
          )}

          {step === "done" && result && (
            <DoneStep
              count={result.count}
              accountName={result.accountName}
              alreadyImportedCount={result.alreadyImportedCount}
              deselectedCount={result.deselectedCount}
              rejectedCount={result.rejectedCount}
              statementStartDate={result.statementStartDate}
              statementEndDate={result.statementEndDate}
              onImportAnother={handleImportAnother}
            />
          )}
        </>
      )}
    </div>
  );
}
