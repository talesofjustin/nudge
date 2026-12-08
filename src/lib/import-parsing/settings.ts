import type { SavedColumnMapping } from "@/lib/supabase/database.types";
import { checkAmountColumn, detectAmountFormat, distinctSignValues, guessExpenseValue, legacyAmountFormat, type AmountDetection, type AmountFormat } from "./amounts";
import { checkDateColumn, describeDateFormat, detectDateFormat, normalizeDateFormat, type DateDetection } from "./dates";

// Everything that decides how cell text becomes a date / signed amount.
// null = not decided yet (ambiguous or nothing fits): the user must choose.
export type ParseSettings = {
  dateFormat: string | null;
  amountFormat: AmountFormat | null;
  // Which value in the sign column means money out (null = no sign column).
  expenseValue: string | null;
  invertSign: boolean;
};

export type SettingsResolution = {
  settings: ParseSettings;
  dateDetection: DateDetection;
  amountDetection: AmountDetection;
  // Reasons the user has to look at the mapping step; empty = safe to go on.
  problems: string[];
};

export function savedFormatFields(settings: ParseSettings): Pick<SavedColumnMapping, "decimalSeparator" | "thousandsSeparator" | "dateFormat" | "expenseValue" | "invertSign"> {
  return {
    decimalSeparator: settings.amountFormat?.decimal ?? "comma",
    thousandsSeparator: settings.amountFormat?.thousands ?? "none",
    dateFormat: settings.dateFormat,
    expenseValue: settings.expenseValue,
    invertSign: settings.invertSign,
  };
}

export function settingsFromSaved(saved: SavedColumnMapping): ParseSettings {
  return {
    // Formats saved as a pattern ("DD-MM-YYYY") become the order they read.
    dateFormat: saved.dateFormat ? normalizeDateFormat(saved.dateFormat) : null,
    amountFormat: saved.thousandsSeparator
      ? { decimal: saved.decimalSeparator, thousands: saved.thousandsSeparator }
      : legacyAmountFormat(saved.decimalSeparator),
    expenseValue: saved.expenseValue,
    invertSign: saved.invertSign ?? false,
  };
}

// Decides the settings for one file. A saved format is kept only if it fits
// EVERY value in this file; otherwise the file is detected afresh, and
// anything detection can't settle is reported in `problems` and left null so
// nothing is guessed.
export function resolveParseSettings(input: {
  dateValues: (string | undefined)[];
  amountValues: (string | undefined)[];
  // Cells of the sign column, or null when none is mapped.
  signValues: (string | undefined)[] | null;
  saved: SavedColumnMapping | null;
}): SettingsResolution {
  const { dateValues, amountValues, signValues, saved } = input;
  const problems: string[] = [];
  const savedSettings = saved ? settingsFromSaved(saved) : null;

  // Date
  const dateDetection = detectDateFormat(dateValues);
  let dateFormat: string | null = null;
  if (savedSettings?.dateFormat) {
    const check = checkDateColumn(dateValues, savedSettings.dateFormat);
    if (check.failures.length === 0) dateFormat = savedSettings.dateFormat;
    else problems.push(`The saved date format (${describeDateFormat(savedSettings.dateFormat)}) doesn't fit this file: ${check.failures.length} of ${check.total} dates don't match it.`);
  }
  if (!dateFormat) {
    if (dateDetection.status === "detected") dateFormat = dateDetection.pattern;
    else if (dateDetection.status === "ambiguous") {
      problems.push(`The dates can be read in more than one way (${dateDetection.candidates.map(describeDateFormat).join(" or ")}) and the order of the rows doesn't settle it. Choose the right format.`);
    } else if (dateDetection.status === "none") {
      problems.push("No standard date format reads every date in this file. Pick one or enter a custom pattern.");
    }
  }

  // Amount
  const amountDetection = detectAmountFormat(amountValues);
  let amountFormat: AmountFormat | null = null;
  if (savedSettings?.amountFormat) {
    const check = checkAmountColumn(amountValues, savedSettings.amountFormat);
    if (check.failures.length === 0) amountFormat = savedSettings.amountFormat;
    else if (saved?.thousandsSeparator) problems.push("The saved amount format doesn't fit this file.");
  }
  if (!amountFormat) {
    if (amountDetection.status === "detected") amountFormat = amountDetection.format;
    else if (amountDetection.status === "ambiguous") {
      const r = amountDetection.readings[0];
      problems.push(`Amounts such as "${r.example.raw}" can be read in more than one way. Choose the decimal and thousands separators.`);
    } else if (amountDetection.status === "none") {
      problems.push("The amounts don't follow one number format. Choose the separators.");
    }
  }

  // Sign
  let expenseValue: string | null = null;
  if (signValues) {
    const distinct = distinctSignValues(signValues);
    if (savedSettings?.expenseValue && distinct.includes(savedSettings.expenseValue)) {
      expenseValue = savedSettings.expenseValue;
    } else {
      if (savedSettings?.expenseValue) problems.push(`The saved debit/credit value "${savedSettings.expenseValue}" doesn't appear in this file.`);
      expenseValue = guessExpenseValue(distinct);
    }
  }

  return {
    settings: { dateFormat, amountFormat, expenseValue, invertSign: savedSettings?.invertSign ?? false },
    dateDetection,
    amountDetection,
    problems,
  };
}
