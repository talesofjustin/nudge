-- The bank's own reference for a transaction (e.g. Knab's "Referentie"),
-- stored so re-importing a statement can tell two otherwise identical
-- transactions apart (same day, same amount, same counterparty). It is
-- NOT unique per transaction — a fee row can share its parent payment's
-- reference — so it only ever refines the date/amount/counterparty match,
-- never replaces it. Rows imported before this column existed are left
-- null and keep matching on date/amount/counterparty alone.
alter table public.transactions
  add column bank_reference text;
