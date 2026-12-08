import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { groupBookIds } from "@/lib/category-scope";

type Cat = { id: string; name: string; color: string; icon: string; kind: Database["public"]["Tables"]["categories"]["Row"]["kind"] };

// Categories with the books they are scoped to (`bookIds`, empty = all
// books). If the category_books table doesn't exist yet (migration not
// applied) every category simply counts as available everywhere.
export async function withCategoryBooks(supabase: SupabaseClient<Database>, categories: Cat[] | null) {
  const list = categories ?? [];
  const { data: links, error } = await supabase.from("category_books").select("category_id, book_id");
  const byCategory = error ? new Map<string, string[]>() : groupBookIds(links ?? []);
  return list.map((c) => ({ ...c, bookIds: byCategory.get(c.id) ?? [] }));
}
