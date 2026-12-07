-- Set on every row of a possible-duplicate group the user has looked at and
-- decided about ("keep all, not duplicates", or the rows they kept after
-- deleting the copies). A group whose rows are all reviewed is no longer
-- offered; if a later import adds a new row that matches it, the group comes
-- back with the already reviewed rows marked, so only the new row needs a
-- decision. Null = not reviewed.
alter table public.transactions
  add column duplicate_reviewed_at timestamptz;
