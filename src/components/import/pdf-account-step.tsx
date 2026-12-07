"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AddAccountDialog } from "@/components/settings/add-account-dialog";
import type { ImportAccountOption } from "@/app/(app)/import/actions";

function formatContract(digits: string): string {
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
}

// Shown when no account carries a statement's contract number yet: the user
// picks (or creates) the account once, and the wizard remembers the number
// on it so the next statement for this card matches automatically.
export function PdfAccountStep({
  contractNumber,
  layoutName,
  accounts,
  initialId,
  onChoose,
  onBack,
}: {
  contractNumber: string;
  layoutName: string;
  accounts: ImportAccountOption[];
  initialId: string | null;
  onChoose: (accountId: string) => void;
  onBack: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  const [dialogOpen, setDialogOpen] = useState(false);

  // Cards first: that's almost always the account being asked about.
  const ordered = [...accounts].sort((a, b) => Number(b.type === "credit_card") - Number(a.type === "credit_card"));
  const linkedElsewhere = (a: ImportAccountOption) => a.contractNumber !== null && a.contractNumber !== contractNumber;

  return (
    <Card className="flex flex-col gap-6">
      <div>
        <h2 className="text-[15px] font-semibold text-ink">Which account is this {layoutName}?</h2>
        <p className="mt-1 text-[13px] text-muted">
          Contract number <span className="font-medium text-foreground">{formatContract(contractNumber)}</span> is not
          linked to an account yet. Choose the account (or add one) and we&apos;ll remember it for your next statement.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        {ordered.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={linkedElsewhere(a)}
            onClick={() => setSelectedId(a.id)}
            className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition-colors disabled:opacity-50 ${
              selectedId === a.id ? "border-violet-400 bg-violet-50" : "border-border hover:border-muted-2"
            }`}
          >
            <span className="text-[13.5px] font-medium text-foreground">{a.name}</span>
            <span className="text-[11.5px] text-muted-2">
              {linkedElsewhere(a) ? "Linked to another card" : a.type === "credit_card" ? "Credit card" : ""}
            </span>
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between">
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <div className="flex items-center gap-3">
          <Button type="button" variant="secondary" onClick={() => setDialogOpen(true)}>
            Add a new account
          </Button>
          <Button type="button" disabled={!selectedId} onClick={() => selectedId && onChoose(selectedId)}>
            Use this account
          </Button>
        </div>
      </div>

      <AddAccountDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        defaultType="credit_card"
        onCreated={(id) => setSelectedId(id)}
      />
    </Card>
  );
}
