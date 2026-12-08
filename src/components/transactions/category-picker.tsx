"use client";

import { ScrollFades, SCROLL_FADE_PAD, useScrollEdges } from "@/components/ui/scroll-fades";
import { useEffect, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FilterChip } from "@/components/ui/pill";
import { CategoryBadge, type CategoryInfo } from "@/components/transactions/category-badge";
import type { BookInfo } from "@/components/transactions/book-picker";
import { categoriesForBook } from "@/lib/category-scope";
import { PencilIcon } from "@/components/icons/dashboard-icons";
import { CATEGORY_ICONS } from "@/lib/category-icons";
import { CATEGORY_COLOR_SWATCHES } from "@/lib/category-colors";
import type { CategoryKind } from "@/lib/supabase/database.types";

type Mode = { view: "list" } | { view: "create" } | { view: "edit"; category: CategoryInfo };

// "Remember for this recipient" defaults off but carries over within a
// session, so someone doing a bulk categorising run doesn't have to
// re-toggle it on every row — sessionStorage rather than a client prop
// because pickers across many rows/rerenders shouldn't need lifted state
// just to share this one preference.
const REMEMBER_STORAGE_KEY = "nudge-remember-category-toggle";

function getStoredRemember(): boolean {
  if (typeof window === "undefined") return false;
  return window.sessionStorage.getItem(REMEMBER_STORAGE_KEY) === "1";
}

export function CategoryPicker({
  categories,
  value,
  recipient,
  onChange,
  onCreateCategory,
  onUpdateCategory,
  emptyLabel,
  unreviewed = false,
  countOthers,
  books = [],
  bookId = null,
}: {
  categories: CategoryInfo[];
  // With more than one book the picker gets a small switch (one segment per
  // book plus All) that only changes which categories are listed. It opens
  // on the transaction's book (`bookId`), or All when there is none.
  books?: BookInfo[];
  bookId?: string | null;
  value: string | null;
  recipient: string | null;
  onChange: (categoryId: string | null, remember: boolean) => void;
  onCreateCategory: (
    name: string,
    color: string,
    icon: string,
    kind: CategoryKind,
    bookIds?: string[],
  ) => Promise<CategoryInfo | null>;
  onUpdateCategory?: (
    id: string,
    updates: { name: string; color: string; icon: string; kind: CategoryKind },
  ) => Promise<void>;
  emptyLabel?: string;
  unreviewed?: boolean;
  // How many OTHER transactions "Remember" will also categorise. Asked each
  // time the picker opens; the same plan that applies them counts them.
  countOthers?: () => Promise<number>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>({ view: "list" });
  const [remember, setRemember] = useState(false);
  const [others, setOthers] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState(CATEGORY_COLOR_SWATCHES[0]);
  const [icon, setIcon] = useState(Object.keys(CATEGORY_ICONS)[0]);
  const [kind, setKind] = useState<CategoryKind>("spending");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  const [listNode, setListNode] = useState<HTMLDivElement | null>(null);
  // "all" or a book id. View-only: never changes the transaction's book.
  const [scope, setScope] = useState<string>("all");
  const showScopeSwitch = books.length > 1;
  const listed = showScopeSwitch && scope !== "all" ? categoriesForBook(categories, scope) : categories;

  const current = categories.find((c) => c.id === value) ?? null;

  // Fades only where there is more to scroll; the list's end padding lets
  // the last category clear the bottom fade (see ui/scroll-fades).
  const edges = useScrollEdges(listNode);

  // "Never wonder where the category you just made went": back in the list
  // with the new category highlighted and scrolled into view, and the
  // picker stays open — creating a category never assigns it, the user
  // picks it (or not) themselves. Runs after the DOM has the new pill in
  // it. Scrolls the list container directly: scrollIntoView would also
  // scroll the page behind the popover.
  useEffect(() => {
    if (!justCreatedId) return;
    const el = document.getElementById(`category-option-${justCreatedId}`);
    const container = el?.parentElement;
    if (!el || !container) return;
    const e = el.getBoundingClientRect();
    const c = container.getBoundingClientRect();
    if (e.bottom > c.bottom) container.scrollTo({ top: container.scrollTop + (e.bottom - c.bottom) + 8, behavior: "smooth" });
    else if (e.top < c.top) container.scrollTo({ top: container.scrollTop - (c.top - e.top) - 8, behavior: "smooth" });
  }, [justCreatedId]);

  function resetForm() {
    setName("");
    setColor(CATEGORY_COLOR_SWATCHES[0]);
    setIcon(Object.keys(CATEGORY_ICONS)[0]);
    setKind("spending");
    setError(null);
  }

  function startCreate() {
    resetForm();
    setMode({ view: "create" });
  }

  function startEdit(category: CategoryInfo) {
    setName(category.name);
    setColor(category.color);
    setIcon(category.icon);
    setKind(category.kind);
    setError(null);
    setMode({ view: "edit", category });
  }

  async function handleCreate() {
    if (!name.trim()) {
      setError("Name is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    // Created in the book currently shown (all books when "All" is selected).
    const created = await onCreateCategory(
      name.trim(),
      color,
      icon,
      kind,
      showScopeSwitch && scope !== "all" ? [scope] : [],
    );
    setSubmitting(false);
    if (!created) {
      setError("Could not create category.");
      return;
    }
    setMode({ view: "list" });
    setJustCreatedId(created.id);
  }

  async function handleSaveEdit() {
    if (mode.view !== "edit" || !name.trim() || !onUpdateCategory) return;
    setSubmitting(true);
    setError(null);
    await onUpdateCategory(mode.category.id, { name: name.trim(), color, icon, kind });
    setSubmitting(false);
    setMode({ view: "list" });
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setRemember(getStoredRemember());
          setScope(bookId && books.some((b) => b.id === bookId) ? bookId : "all");
          setOthers(null);
          if (countOthers && recipient) void countOthers().then(setOthers);
        } else {
          setMode({ view: "list" });
          resetForm();
          setJustCreatedId(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className="max-w-full cursor-pointer rounded-full transition-opacity hover:opacity-80">
          <CategoryBadge category={current} emptyLabel={emptyLabel} unreviewed={unreviewed} className="max-w-full" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-96">
        {mode.view === "list" ? (
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => {
                onChange(null, false);
                setOpen(false);
              }}
              className="flex items-center rounded-xl px-2 py-2 text-left hover:bg-canvas"
            >
              <CategoryBadge category={null} />
            </button>

            {showScopeSwitch && (
              <div
                role="tablist"
                aria-label="Show categories of"
                className="flex items-center gap-0.5 rounded-full bg-canvas p-0.5"
              >
                {[{ id: "all", name: "All" }, ...books].map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    role="tab"
                    aria-selected={scope === b.id}
                    onClick={() => setScope(b.id)}
                    className={`min-w-0 flex-1 truncate rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      scope === b.id ? "bg-surface text-foreground shadow-soft" : "text-muted hover:text-foreground"
                    }`}
                  >
                    {b.name}
                  </button>
                ))}
              </div>
            )}

            <div className="relative">
              <div
                ref={setListNode}
                className={`themed-scrollbar grid max-h-72 grid-cols-2 content-start gap-1.5 overflow-y-auto ${SCROLL_FADE_PAD}`}
              >
                {listed.map((c) => (
                  <div
                    key={c.id}
                    id={`category-option-${c.id}`}
                    className={`group relative rounded-full transition-shadow duration-500 ${
                      justCreatedId === c.id ? "ring-2 ring-violet-400 ring-offset-1 ring-offset-surface" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onChange(c.id, remember);
                        setOpen(false);
                      }}
                      className="block w-full text-left"
                    >
                      <CategoryBadge category={c} className="w-full max-w-full" />
                    </button>
                    {onUpdateCategory && (
                      <Tooltip content={`Edit ${c.name}`}>
                        <button
                          type="button"
                          onClick={() => startEdit(c)}
                          className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-surface text-muted-2 opacity-0 shadow-soft transition-opacity hover:text-foreground group-hover:opacity-100"
                        >
                          <PencilIcon className="h-3 w-3" />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                ))}
              </div>
              <ScrollFades top={edges.top} bottom={edges.bottom} />
            </div>

            {recipient && (
              <label className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-[12.5px] text-muted">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => {
                    setRemember(e.target.checked);
                    window.sessionStorage.setItem(REMEMBER_STORAGE_KEY, e.target.checked ? "1" : "0");
                  }}
                  className="h-3.5 w-3.5 rounded border-border accent-[var(--violet-600)]"
                />
                <span className="flex min-w-0 flex-col">
                  <span>Remember for {recipient}</span>
                  {countOthers && others !== null && others > 0 && (
                    <span className="text-[11px] text-muted-2">
                      Also applies to {others} other transaction{others === 1 ? "" : "s"}
                    </span>
                  )}
                </span>
              </label>
            )}

            <div className="mt-1 border-t border-border pt-2">
              <button
                type="button"
                onClick={startCreate}
                className="w-full rounded-xl px-2 py-2 text-left text-[13px] font-medium text-violet-600 hover:bg-canvas"
              >
                + New category
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Input
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Pets"
              autoFocus
            />

            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-muted">Kind</span>
              <div className="flex gap-2">
                <FilterChip active={kind === "spending"} onClick={() => setKind("spending")}>
                  Spending
                </FilterChip>
                <FilterChip active={kind === "saving"} onClick={() => setKind("saving")}>
                  Saving
                </FilterChip>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-muted">Color</span>
              <div className="flex flex-wrap gap-2">
                {CATEGORY_COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    aria-label={swatch}
                    className={`h-6 w-6 rounded-full transition-transform ${
                      color === swatch ? "scale-110 ring-2 ring-offset-2 ring-offset-surface" : ""
                    }`}
                    style={{ backgroundColor: swatch, ["--tw-ring-color" as string]: swatch }}
                  />
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-muted">Icon</span>
              <div className="grid grid-cols-6 gap-2">
                {Object.entries(CATEGORY_ICONS).map(([key, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setIcon(key)}
                    aria-label={key}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                      icon === key
                        ? "border-violet-400 bg-canvas"
                        : "border-transparent hover:bg-canvas"
                    }`}
                  >
                    <Icon className="h-4 w-4 text-foreground" />
                  </button>
                ))}
              </div>
            </div>

            {error && (
              <p className="text-[12px] text-danger" role="alert">
                {error}
              </p>
            )}

            <div className="flex items-center justify-between pt-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setMode({ view: "list" })}>
                Back
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={mode.view === "create" ? handleCreate : handleSaveEdit}
                disabled={submitting}
              >
                {submitting ? (mode.view === "create" ? "Creating…" : "Saving…") : mode.view === "create" ? "Create" : "Save"}
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
