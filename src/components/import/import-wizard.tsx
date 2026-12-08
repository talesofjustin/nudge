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
import { PdfAccountStep } from "@/components/import/pdf-account-step";
import { ProcessingIndicator } from "@/components/import/processing-indicator";
import {
  guessColumnMappingWithNotes,
  mapRows,
  resolveSavedMapping,
  splitMappedRows,
  type ColumnMapping,
  type ParsedRow,
} from "@/lib/csv";
import {
  importTransactions,
  markOwnAccountTransfer,
  saveAccountContractNumber,
  saveColumnMapping,
  type ImportAccountOption,
} from "@/app/(app)/import/actions";
import { decidePdfAccount, type PdfFileOutcome } from "@/lib/pdf-import";
import type { ContractNotice } from "@/components/import/review-step";
import type { ImportRow, ImportSubmitRow, RejectedRow } from "@/lib/import-matching";
import { upsertUserSettings, type UserSettings } from "@/lib/user-settings";
import {
  analyzeCsvStructure,
  nameBlankHeader,
  NO_TABLE_MESSAGE,
  NO_TRANSACTIONS_MESSAGE,
  resolveParseSettings,
  savedFormatFields,
  type ParseSettings,
} from "@/lib/import-parsing";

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
  settings,
}: {
  accounts: ImportAccountOption[];
  settings: UserSettings;
}) {
  const router = useRouter();

  const [step, setStep] = useState<Step>("account");
  const [accountId, setAccountId] = useState<string | null>(accounts[0]?.id ?? null);
  const selectedAccount = accounts.find((a) => a.id === accountId) ?? null;

  const [reading, setReading] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsePreview, setParsePreview] = useState<string[] | null>(null);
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
    // Per-file results of a multi-PDF import (one import record each).
    files?: { fileName: string; count: number; alreadyImportedCount: number; rejectedCount: number }[];
  } | null>(null);

  // PDF statements: the per-file outcomes of the last upload (null = CSV
  // flow), the contract awaiting an account choice, and a short note shown
  // on the review step.
  const [pdfOutcomes, setPdfOutcomes] = useState<PdfFileOutcome[] | null>(null);
  const [pdfFileErrors, setPdfFileErrors] = useState<{ fileName: string; error: string }[]>([]);
  const [pdfPrompt, setPdfPrompt] = useState<{ contractNumber: string; layoutName: string } | null>(null);
  const [reviewNote, setReviewNote] = useState<string | null>(null);
  const [contractNotice, setContractNotice] = useState<ContractNotice | null>(null);

  const [timezone] = useState(
    () => settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
  );

  useEffect(() => {
    if (settings.timezone) return;
    void upsertUserSettings({ timezone });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One CSV, or any number of PDF statements. A mix (or several CSVs) is
  // refused with a message rather than guessing what was meant.
  function handleFiles(files: File[]) {
    setParseError(null);
    setPdfFileErrors([]);
    const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    const others = files.filter((f) => !pdfs.includes(f));

    if (pdfs.length > 0 && others.length > 0) {
      setParseError("Choose either one CSV file or one or more PDF statements — not both at once.");
      return;
    }
    if (pdfs.length === 0) {
      if (others.length > 1) {
        setParseError("Choose one CSV file at a time (several PDF statements can be imported together).");
        return;
      }
      setPdfOutcomes(null);
    setContractNotice(null);
      handleFile(others[0]);
      return;
    }
    void handlePdfs(pdfs);
  }

  async function parsePdf(file: File): Promise<PdfFileOutcome> {
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetch("/import/pdf", { method: "POST", body: form });
      if (!res.ok) {
        return {
          ok: false,
          fileName: file.name,
          kind: "invalid",
          error: res.status === 401 ? "You're logged out — log in again." : `The server couldn't read this PDF (status ${res.status}).`,
        };
      }
      return (await res.json()) as PdfFileOutcome;
    } catch {
      return { ok: false, fileName: file.name, kind: "invalid", error: "The PDF couldn't be sent to the server for reading." };
    }
  }

  async function handlePdfs(files: File[]) {
    setReading(true);
    const outcomes = await Promise.all(files.map(parsePdf));
    setReading(false);

    setPdfFileErrors(outcomes.filter((o) => !o.ok).map((o) => ({ fileName: o.fileName, error: (o as { error: string }).error })));
    const good = outcomes.filter((o): o is Extract<PdfFileOutcome, { ok: true }> => o.ok);
    if (good.length === 0) return;

    const contracts = Array.from(new Set(good.map((o) => o.statement.contractNumber)));
    if (contracts.length > 1) {
      setParseError(`These statements belong to ${contracts.length} different contracts. Import the statements of one card at a time.`);
      return;
    }

    setPdfOutcomes(outcomes);
    const contract = contracts[0];
    // The account chosen at the start is the account for these statements;
    // it is only asked here when none was chosen.
    const decision = decidePdfAccount(selectedAccount, accounts, contract);
    switch (decision.kind) {
      case "use":
        startPdfReview(outcomes, null);
        return;
      case "save": {
        const saved = await saveAccountContractNumber(selectedAccount!.id, contract);
        startPdfReview(
          outcomes,
          saved.success
            ? `Contract number ${contract} saved on ${selectedAccount!.name}.`
            : `The contract number couldn't be saved on ${selectedAccount!.name} (${saved.error}).`,
        );
        if (saved.success) router.refresh();
        return;
      }
      case "other-account":
        startPdfReview(outcomes, null, {
          kind: "other-account",
          contract,
          selectedName: selectedAccount!.name,
          matchId: decision.match.id,
          matchName: decision.match.name,
        });
        return;
      case "mismatch":
        startPdfReview(outcomes, null, {
          kind: "mismatch",
          contract,
          selectedName: selectedAccount!.name,
          selectedContract: decision.selectedContract,
          matchId: decision.match?.id ?? null,
          matchName: decision.match?.name ?? null,
        });
        return;
      case "ask":
        if (decision.match) {
          setAccountId(decision.match.id);
          startPdfReview(outcomes, `Matched to ${decision.match.name} by its contract number.`);
        } else {
          setPdfPrompt({ contractNumber: contract, layoutName: good[0].statement.layoutName });
        }
        return;
    }
  }

  function startPdfReview(outcomes: PdfFileOutcome[], note: string | null, notice: ContractNotice | null = null) {
    setContractNotice(notice);
    const good = outcomes.filter((o): o is Extract<PdfFileOutcome, { ok: true }> => o.ok);
    const rows = good.flatMap((o) => o.statement.rows.map((r) => ({ ...r, source: o.fileName })));
    const rejected = good.flatMap((o) => o.statement.rejected.map((r) => ({ ...r, source: o.fileName })));
    setPendingRows(rows);
    setPendingRejected(rejected);
    setParsedTotal(rows.length + rejected.length);
    setUsedMapping(null);
    setUsedSavedMapping(true);
    setFileName(null);
    setReviewNote(note);
    setPdfPrompt(null);
    setStep("review");
  }

  async function handlePdfAccountChosen(chosenId: string) {
    if (!pdfOutcomes || !pdfPrompt) return;
    setAccountId(chosenId);
    const saved = await saveAccountContractNumber(chosenId, pdfPrompt.contractNumber);
    const name = accounts.find((a) => a.id === chosenId)?.name;
    startPdfReview(
      pdfOutcomes,
      saved.success
        ? `Contract number saved${name ? ` on ${name}` : ""}: your next statement for this card will match automatically.`
        : `The contract number couldn't be saved on the account (${saved.error}), so you'll be asked again next time.`,
    );
    router.refresh();
  }

  function handleFile(file: File) {
    setContractNotice(null);
    setReading(true);
    setParseError(null);
    setParsePreview(null);
    setFileName(file.name || null);

    // First look at the raw rows: a file without transactions, or one that is
    // not a transaction table, stops here, before any mapping step.
    Papa.parse<string[]>(file, {
      header: false,
      skipEmptyLines: false,
      complete: (raw) => {
        const structure = analyzeCsvStructure(raw.data);
        if (structure.kind === "ok") {
          parseWithHeaders(file);
          return;
        }
        setReading(false);
        if (structure.kind === "empty") setParseError("This file doesn't contain any rows.");
        else if (structure.kind === "no-transactions") setParseError(NO_TRANSACTIONS_MESSAGE);
        else {
          setParseError(NO_TABLE_MESSAGE);
          setParsePreview(structure.preview);
        }
      },
      error: (err) => {
        setReading(false);
        setParseError(err.message || "Could not read this file.");
      },
    });
  }

  function parseWithHeaders(file: File) {
    Papa.parse<ParsedRow>(file, {
      header: true,
      skipEmptyLines: true,
      // An empty header cell becomes "(column 7)" so it can be shown and mapped.
      transformHeader: nameBlankHeader,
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
        const { mapping: guessed, notes: guessNotes } = guessColumnMappingWithNotes(fields, results.data);
        // A mapping saved for this account may not fit this file (a different
        // bank's export, renamed columns). Applying it anyway would reject
        // every row, so fall back to the mapping step and say why.
        // Saved names are matched forgivingly (a trailing space added or
        // dropped by the bank still matches) to this file's own headers.
        const resolved = saved ? resolveSavedMapping(saved, fields) : null;
        const missingColumns = resolved?.missing ?? [];
        const fits = !!saved && missingColumns.length === 0;

        const columns: ColumnMapping =
          saved && resolved && fits
            ? {
                date: resolved.mapping.date ?? null,
                amount: resolved.mapping.amount ?? null,
                recipient: resolved.mapping.recipient ?? null,
                description: resolved.mapping.description ?? null,
                sign: resolved.mapping.sign ?? null,
                counterpartyIban: resolved.mapping.counterpartyIban ?? null,
                // Mappings saved before references existed have no key at all.
                reference: saved.reference === undefined ? guessed.reference : (resolved.mapping.reference ?? null),
              }
            : guessed;

        // Formats are decided for THIS file from its whole date/amount/sign
        // columns; a saved format is kept only if it fits every value.
        const resolution = resolveParseSettings({
          dateValues: columns.date ? results.data.map((r) => r[columns.date!]) : [],
          amountValues: columns.amount ? results.data.map((r) => r[columns.amount!]) : [],
          signValues: columns.sign ? results.data.map((r) => r[columns.sign!]) : null,
          saved: fits ? saved : null,
        });
        setParseSettings(resolution.settings);

        if (saved && fits && resolution.problems.length === 0) {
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
          if (columns === guessed && guessNotes.length > 0) {
            setMappingNotice((prev) => [prev, ...guessNotes].filter(Boolean).join(" "));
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

  // One import record per PDF file, written one after another; a failure
  // stops at that file (earlier files stay imported) and a retry skips
  // everything already written.
  async function handlePdfFinalConfirm(submitRows: ImportSubmitRow[], bookOverrides: Record<string, string>) {
    if (!accountId || !pdfOutcomes) return;
    setSubmitting(true);
    setSubmitError(null);

    const files = pdfOutcomes.filter((o): o is Extract<PdfFileOutcome, { ok: true }> => o.ok);
    const linkedIbans = new Set(files.map((o) => o.statement.linkedIban));
    const usesLinkedAccount = submitRows.some((r) => r.selected && r.counterpartyIban && linkedIbans.has(r.counterpartyIban));

    try {
      if (usesLinkedAccount) {
        for (const iban of linkedIbans) {
          const marked = await markOwnAccountTransfer(iban, "ING current account (linked to your credit card)");
          if (!marked.success) {
            setSubmitting(false);
            setSubmitError(`Couldn't mark your linked current account as a transfer account: ${marked.error}. Nothing was imported.`);
            return;
          }
        }
      }

      const summary: NonNullable<typeof result>["files"] = [];
      let accountName = "";
      let start: string | null = null;
      let end: string | null = null;
      const total = { count: 0, already: 0, deselected: 0, rejected: 0 };

      for (const file of files) {
        const fileRows = submitRows.filter((r) => r.source === file.fileName);
        // A file with nothing importable (blocked, or all rows rejected)
        // gets no import record.
        if (fileRows.length === 0) continue;

        const res = await importTransactions(accountId, fileRows, file.fileName, file.statement.rejected.length, bookOverrides);
        if (!res.success) {
          setSubmitting(false);
          setSubmitError(
            `${file.fileName}: ${res.error}${summary.length > 0 ? ` (${summary.length} earlier file${summary.length === 1 ? " was" : "s were"} already imported.)` : ""}`,
          );
          return;
        }
        summary.push({ fileName: file.fileName, count: res.count, alreadyImportedCount: res.alreadyImportedCount, rejectedCount: res.rejectedCount });
        accountName = res.accountName;
        total.count += res.count;
        total.already += res.alreadyImportedCount;
        total.deselected += res.deselectedCount;
        total.rejected += res.rejectedCount;
        if (res.statementStartDate && (!start || res.statementStartDate < start)) start = res.statementStartDate;
        if (res.statementEndDate && (!end || res.statementEndDate > end)) end = res.statementEndDate;
      }

      // Files with nothing to write still count their rejected rows.
      for (const file of files) {
        if (!summary.some((f) => f.fileName === file.fileName)) {
          summary.push({ fileName: file.fileName, count: 0, alreadyImportedCount: 0, rejectedCount: file.statement.rejected.length });
          total.rejected += file.statement.rejected.length;
        }
      }

      setSubmitting(false);
      setResult({
        count: total.count,
        accountName: accountName || (accounts.find((a) => a.id === accountId)?.name ?? ""),
        skippedCount: total.already + total.deselected + total.rejected,
        alreadyImportedCount: total.already,
        deselectedCount: total.deselected,
        rejectedCount: total.rejected,
        statementStartDate: start,
        statementEndDate: end,
        files: summary,
      });
      setStep("done");
      router.refresh();
    } catch (err) {
      console.error("[import] pdf import rejected:", err);
      setSubmitting(false);
      setSubmitError(
        "The import request didn't complete (it may have timed out). Some rows may have been written — retrying is safe, rows already imported are skipped.",
      );
    }
  }

  async function handleFinalConfirm(submitRows: ImportSubmitRow[], bookOverrides: Record<string, string>) {
    if (pdfOutcomes) return handlePdfFinalConfirm(submitRows, bookOverrides);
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
    setPdfOutcomes(null);
    setContractNotice(null);
    setPdfFileErrors([]);
    setPdfPrompt(null);
    setReviewNote(null);
    setResult(null);
    setStep("account");
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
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

          {step === "upload" && !showMappingUi && !pdfPrompt && (
            <UploadStep onFiles={handleFiles} reading={reading} error={parseError} preview={parsePreview} fileErrors={pdfFileErrors} />
          )}

          {step === "upload" && pdfPrompt && (
            <PdfAccountStep
              contractNumber={pdfPrompt.contractNumber}
              layoutName={pdfPrompt.layoutName}
              accounts={accounts}
              initialId={accountId}
              onChoose={handlePdfAccountChosen}
              onBack={() => {
                setPdfPrompt(null);
                setPdfOutcomes(null);
    setContractNotice(null);
              }}
            />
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
              // A different account means a fresh check against its rows.
              key={accountId ?? "none"}
              rows={pendingRows}
              rejected={pendingRejected}
              parsedTotal={parsedTotal}
              accountId={accountId!}
              mapping={usedMapping}
              onEditMapping={handleEditMapping}
              onBack={() => {
                setStep("upload");
                if (!usedSavedMapping) setShowMappingUi(true);
              }}
              onConfirm={handleFinalConfirm}
              submitError={submitError}
              pdfFiles={pdfOutcomes}
              note={reviewNote}
              contractNotice={contractNotice}
              onSwitchAccount={(id) => {
                setAccountId(id);
                setContractNotice(null);
                setReviewNote(`Switched to ${accounts.find((a) => a.id === id)?.name ?? "the matching account"}.`);
              }}
            />
          )}

          {step === "done" && result && (
            <DoneStep
              count={result.count}
              accountName={result.accountName}
              alreadyImportedCount={result.alreadyImportedCount}
              deselectedCount={result.deselectedCount}
              rejectedCount={result.rejectedCount}
              files={result.files}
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
