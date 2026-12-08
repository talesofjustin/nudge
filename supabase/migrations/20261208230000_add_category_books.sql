-- Categories per book. A category can be scoped to one or more books; a
-- category with NO rows here is available in every book, so everything that
-- exists today keeps working unchanged. Nothing is re-scoped automatically
-- and no transaction, budget or rule is touched.
create table public.category_books (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  book_id uuid not null references public.books (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (category_id, book_id)
);

create index category_books_user_id_idx on public.category_books (user_id);
create index category_books_category_id_idx on public.category_books (category_id);

alter table public.category_books enable row level security;

create policy "category_books_select_own" on public.category_books
  for select using (user_id = (select auth.uid()));
create policy "category_books_insert_own" on public.category_books
  for insert with check (user_id = (select auth.uid()));
create policy "category_books_update_own" on public.category_books
  for update using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "category_books_delete_own" on public.category_books
  for delete using (user_id = (select auth.uid()));
