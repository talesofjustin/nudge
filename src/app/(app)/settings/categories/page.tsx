import { createClient } from "@/lib/supabase/server";
import { withCategoryBooks } from "@/lib/load-categories";
import { CategoriesManager } from "@/components/settings/categories-manager";

export default async function CategoriesSettingsPage() {
  const supabase = await createClient();
  const { data: categories } = await supabase
    .from("categories")
    .select("id, name, color, icon, kind")
    .order("sort_order", { ascending: true });

  const { data: books } = await supabase.from("books").select("id, name").order("created_at", { ascending: true });
  return <CategoriesManager categories={await withCategoryBooks(supabase, categories)} books={books ?? []} />;
}
