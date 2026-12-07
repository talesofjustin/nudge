-- The contract number printed on a statement PDF (ING Creditcard's
-- "Overeenkomstnummer"), stored digits-only on the account it belongs to so
-- the next statement for that card is matched to the account automatically
-- instead of asking again. At most one account per user per contract.
alter table public.accounts
  add column contract_number text;

create unique index accounts_user_contract_number_idx
  on public.accounts (user_id, contract_number)
  where contract_number is not null;
