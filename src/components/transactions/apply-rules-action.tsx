"use client";

import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import {
  applyAllRules,
  previewApplyRules,
  type AppliedChange,
  type RulePreview,
  type RuleScope,
} from "@/app/(app)/transactions/rule-actions";

// "Apply rules to uncategorised transactions": shows what it WILL do first
// (the same plan that applies), then applies on confirm. Never touches a
// manual or confirmed category, or a transfer; respects the given scope.
export function ApplyRulesAction({
  scope,
  variant = "chip",
  onApplied,
}: {
  scope: RuleScope;
  variant?: "chip" | "button";
  onApplied: (result: { changes: AppliedChange[]; recipients: number; ambiguous: number }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<RulePreview | null>(null);
  const [applying, setApplying] = useState(false);
  const [failed, setFailed] = useState(false);

  async function loadPreview() {
    setPreview(null);
    setFailed(false);
    setPreview(await previewApplyRules(scope));
  }

  async function apply() {
    setApplying(true);
    setFailed(false);
    const res = await applyAllRules(scope);
    setApplying(false);
    if (res.changes.length === 0 && !res.success) {
      setFailed(true);
      return;
    }
    setOpen(false);
    if (res.changes.length > 0) onApplied({ changes: res.changes, recipients: res.recipients, ambiguous: res.ambiguous });
  }

  const scoped = scope.bookId || scope.accountId;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void loadPreview();
      }}
    >
      <PopoverTrigger asChild>
        {variant === "chip" ? (
          <button
            type="button"
            className="inline-flex h-7 items-center rounded-full border border-border px-2.5 text-[12px] font-medium text-muted transition-colors hover:border-muted-2 hover:text-foreground"
          >
            Apply rules
          </button>
        ) : (
          <Button type="button" variant="secondary" size="sm">
            Apply rules to uncategorised transactions
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-72" align="end">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <p className="text-[13px] font-medium text-foreground">Apply rules to uncategorised transactions</p>
            {preview === null ? (
              <p className="text-[12.5px] text-muted">Checking…</p>
            ) : preview.count === 0 ? (
              <p className="text-[12.5px] text-muted">Nothing to apply{scoped ? " in this view" : ""}.</p>
            ) : (
              <p className="text-[12.5px] text-muted">
                Will categorise {preview.count} transaction{preview.count === 1 ? "" : "s"},{" "}
                {preview.recipients} recipient{preview.recipients === 1 ? "" : "s"}
                {scoped ? " in the current filter" : ""}. Manual and confirmed categories and transfers stay as they are.
              </p>
            )}
            {preview && preview.ambiguous > 0 && (
              <p className="text-[12px] text-muted-2">
                {preview.ambiguous} transaction{preview.ambiguous === 1 ? "" : "s"} skipped: multiple rules match.
              </p>
            )}
            {failed && (
              <p className="text-[12px] text-danger" role="alert">
                Not everything could be applied. Nothing was hidden — try again.
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={applying || !preview || preview.count === 0} onClick={apply}>
              {applying ? "Applying…" : "Apply"}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
