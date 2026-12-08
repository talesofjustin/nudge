"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ConfirmDeleteButton } from "@/components/ui/confirm-delete-button";
import { type CategoryInfo } from "@/components/transactions/category-badge";
import { CATEGORY_ICONS } from "@/lib/category-icons";
import { CATEGORY_COLOR_SWATCHES } from "@/lib/category-colors";
import {
  createCategory,
  updateCategory,
  deleteCategory,
  reorderCategories,
  setCategoryBooks,
} from "@/app/(app)/transactions/actions";
import type { BookInfo } from "@/components/transactions/book-picker";
import { normalizeScope, scopeLabel } from "@/lib/category-scope";
import type { CategoryKind } from "@/lib/supabase/database.types";

type Category = CategoryInfo;

function GripIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className}>
      <circle cx="5" cy="3" r="1.2" />
      <circle cx="11" cy="3" r="1.2" />
      <circle cx="5" cy="8" r="1.2" />
      <circle cx="11" cy="8" r="1.2" />
      <circle cx="5" cy="13" r="1.2" />
      <circle cx="11" cy="13" r="1.2" />
    </svg>
  );
}

function ColorPopover({ color, onChange }: { color: string; onChange: (color: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Change color"
          className="h-5 w-5 shrink-0 rounded-full transition-transform hover:scale-110"
          style={{ backgroundColor: color }}
        />
      </PopoverTrigger>
      <PopoverContent className="w-auto" align="start">
        <div className="flex max-w-48 flex-wrap gap-2">
          {CATEGORY_COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              onClick={() => {
                onChange(swatch);
                setOpen(false);
              }}
              aria-label={swatch}
              className={`h-6 w-6 rounded-full transition-transform ${
                color === swatch ? "scale-110 ring-2 ring-offset-2 ring-offset-surface" : ""
              }`}
              style={{ backgroundColor: swatch, ["--tw-ring-color" as string]: swatch }}
            />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function IconPopover({ icon, onChange }: { icon: string; onChange: (icon: string) => void }) {
  const [open, setOpen] = useState(false);
  const Icon = CATEGORY_ICONS[icon];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Change icon"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-canvas hover:text-foreground"
        >
          {Icon && <Icon className="h-4 w-4" />}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto" align="start">
        <div className="grid grid-cols-6 gap-2">
          {Object.entries(CATEGORY_ICONS).map(([key, IconOption]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                onChange(key);
                setOpen(false);
              }}
              aria-label={key}
              className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                icon === key ? "border-violet-400 bg-canvas" : "border-transparent hover:bg-canvas"
              }`}
            >
              <IconOption className="h-4 w-4 text-foreground" />
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NamePopover({ name, onSave }: { name: string; onSave: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(name);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setValue(name);
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className="min-w-0 truncate text-left text-[13.5px] font-medium text-foreground hover:underline">
          {name}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-56" align="start">
        <Input label="Name" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        <Button
          type="button"
          size="sm"
          className="mt-3 w-full"
          onClick={() => {
            if (value.trim()) onSave(value.trim());
            setOpen(false);
          }}
        >
          Save
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function KindToggle({ kind, onChange }: { kind: CategoryKind; onChange: (kind: CategoryKind) => void }) {
  return (
    <div className="flex shrink-0 gap-1 rounded-full bg-canvas p-0.5">
      {(["spending", "saving"] as const).map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => onChange(k)}
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize transition-colors ${
            kind === k ? "bg-ink-solid text-white" : "text-muted hover:text-foreground"
          }`}
        >
          {k}
        </button>
      ))}
    </div>
  );
}

// "Used in": which books a category is available in. All books on (or none
// stored) = available everywhere. Changing it never touches the category on
// existing transactions, it only changes where it is offered.
function UsedInPopover({
  category,
  books,
  onChange,
}: {
  category: Category;
  books: BookInfo[];
  onChange: (bookIds: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const all = books.map((b) => b.id);
  const selected = category.bookIds && category.bookIds.length > 0 ? category.bookIds : all;

  function toggle(id: string) {
    const next = selected.includes(id) ? selected.filter((b) => b !== id) : [...selected, id];
    if (next.length === 0) return; // at least one book stays on
    onChange(normalizeScope(next, all));
  }

  const everywhere = !category.bookIds || category.bookIds.length === 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Used in: ${scopeLabel(category, books)}. Change`}
          className={`w-28 shrink-0 truncate rounded-full px-2.5 py-1 text-center text-[11.5px] font-medium transition-colors ${
            everywhere ? "bg-canvas text-muted hover:text-foreground" : "bg-violet-50 text-violet-600"
          }`}
        >
          {scopeLabel(category, books)}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-52 p-2" align="end">
        <p className="px-1.5 pb-1 text-[11.5px] font-medium text-muted">Used in</p>
        {books.map((b) => (
          <label key={b.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 text-[13px] hover:bg-canvas">
            <input
              type="checkbox"
              checked={selected.includes(b.id)}
              onChange={() => toggle(b.id)}
              className="h-3.5 w-3.5 rounded border-border accent-[var(--violet-600)]"
            />
            {b.name}
          </label>
        ))}
        <p className="px-1.5 pt-1 text-[11px] text-muted-2">All books on = available everywhere.</p>
      </PopoverContent>
    </Popover>
  );
}

function CategoryRow({
  category,
  books,
  onChangeBooks,
  dragging,
  onUpdate,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  category: Category;
  books: BookInfo[];
  onChangeBooks: (bookIds: string[]) => void;
  dragging: boolean;
  onUpdate: (updates: Partial<Omit<Category, "id">>) => void;
  onDelete: () => Promise<void>;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}) {
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`flex items-center gap-3 rounded-xl px-2 py-2 transition-opacity ${dragging ? "opacity-40" : ""}`}
    >
      <span className="flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-muted-2 active:cursor-grabbing">
        <GripIcon className="h-3.5 w-3.5" />
      </span>
      <ColorPopover color={category.color} onChange={(color) => onUpdate({ color })} />
      <IconPopover icon={category.icon} onChange={(icon) => onUpdate({ icon })} />
      <div className="min-w-0 flex-1">
        <NamePopover name={category.name} onSave={(name) => onUpdate({ name })} />
      </div>
      {books.length > 1 && <UsedInPopover category={category} books={books} onChange={onChangeBooks} />}
      <KindToggle kind={category.kind} onChange={(kind) => onUpdate({ kind })} />
      <ConfirmDeleteButton onConfirm={onDelete} />
    </div>
  );
}

// Mirrors CategoryRow's exact structure (same slot widths/order: grip,
// color, icon, name, kind toggle, delete) so the row that appears when
// adding a category sits in the identical layout as one that already
// exists — no shift once it's committed and re-renders as a real row. No
// Add/Cancel chrome: the name field is live and editable the instant this
// row mounts, Enter or blur commits it, and the trash icon in the delete
// slot discards the draft — the same "undo a mistake" affordance an
// already-created row gets via its own delete button.
function NewCategoryRow({
  onCreate,
  onDiscard,
  showScopeSlot = false,
}: {
  showScopeSlot?: boolean;
  onCreate: (name: string, color: string, icon: string, kind: CategoryKind) => Promise<void>;
  onDiscard: () => void;
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState(CATEGORY_COLOR_SWATCHES[0]);
  const [icon, setIcon] = useState(Object.keys(CATEGORY_ICONS)[0]);
  const [kind, setKind] = useState<CategoryKind>("spending");
  const [committing, setCommitting] = useState(false);

  async function commit() {
    const trimmed = name.trim();
    if (committing) return;
    if (!trimmed) {
      onDiscard();
      return;
    }
    setCommitting(true);
    await onCreate(trimmed, color, icon, kind);
    // No need to reset `committing` — this row unmounts once the caller
    // appends the real category and clears the draft.
  }

  return (
    <div className="flex items-center gap-3 rounded-xl bg-canvas px-2 py-2">
      <span className="flex h-5 w-4 shrink-0 items-center justify-center" />
      <ColorPopover color={color} onChange={setColor} />
      <IconPopover icon={icon} onChange={setIcon} />
      <div className="min-w-0 flex-1">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") onDiscard();
          }}
          placeholder="Category name"
          autoFocus
          disabled={committing}
          className="h-8 w-full"
        />
      </div>
      {showScopeSlot && <span className="w-28 shrink-0 text-center text-[11.5px] text-muted-2">All books</span>}
      <KindToggle kind={kind} onChange={setKind} />
      <button
        type="button"
        onClick={onDiscard}
        disabled={committing}
        className="text-[12.5px] font-medium text-muted-2 hover:text-danger disabled:opacity-50"
      >
        Delete
      </button>
    </div>
  );
}

export function CategoriesManager({ categories: initial, books = [] }: { categories: Category[]; books?: BookInfo[] }) {
  const [categories, setCategories] = useState(initial);
  const [toast, setToast] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draggedId, setDraggedId] = useState<string | null>(null);

  async function handleCreate(name: string, color: string, icon: string, kind: CategoryKind) {
    const created = await createCategory(name, color, icon, kind);
    if (created) setCategories((prev) => [...prev, created]);
    setCreating(false);
  }

  function handleChangeBooks(id: string, bookIds: string[]) {
    const name = categories.find((c) => c.id === id)?.name ?? "Category";
    setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, bookIds } : c)));
    void setCategoryBooks(id, bookIds).then((res) => {
      setToast(res.success ? `${name} is now used in: ${scopeLabel({ id, bookIds }, books)}` : `Couldn't change where ${name} is used.`);
      setTimeout(() => setToast(null), 3500);
    });
  }

  function handleUpdate(id: string, updates: Partial<Omit<Category, "id">>) {
    setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));
    void updateCategory(id, updates);
  }

  async function handleDelete(id: string) {
    setCategories((prev) => prev.filter((c) => c.id !== id));
    await deleteCategory(id);
  }

  function handleDrop(overId: string) {
    if (!draggedId || draggedId === overId) {
      setDraggedId(null);
      return;
    }
    const fromIdx = categories.findIndex((c) => c.id === draggedId);
    const toIdx = categories.findIndex((c) => c.id === overId);
    if (fromIdx === -1 || toIdx === -1) {
      setDraggedId(null);
      return;
    }
    const next = [...categories];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setCategories(next);
    setDraggedId(null);
    void reorderCategories(next.map((c) => c.id));
  }

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">Categories</h2>
          <p className="mt-1 text-[13px] text-muted">
            What transactions are for. Drag to reorder — the order shown here is used everywhere
            categories are listed.
          </p>
        </div>
        {!creating && (
          <Button type="button" variant="secondary" size="sm" onClick={() => setCreating(true)} className="shrink-0">
            New category
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-0.5">
        {creating && (
          <NewCategoryRow onCreate={handleCreate} onDiscard={() => setCreating(false)} showScopeSlot={books.length > 1} />
        )}

        {categories.length === 0 && !creating ? (
          <p className="text-[13px] text-muted-2">No categories yet.</p>
        ) : (
          categories.map((c) => (
            <CategoryRow
              key={c.id}
              category={c}
              books={books}
              onChangeBooks={(bookIds) => handleChangeBooks(c.id, bookIds)}
              dragging={draggedId === c.id}
              onUpdate={(updates) => handleUpdate(c.id, updates)}
              onDelete={() => handleDelete(c.id)}
              onDragStart={() => setDraggedId(c.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => handleDrop(c.id)}
              onDragEnd={() => setDraggedId(null)}
            />
          ))
        )}
      </div>

      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2" role="status">
          <div className="shadow-soft rounded-full bg-ink-solid px-4 py-2.5 text-[13px] text-white">{toast}</div>
        </div>
      )}
    </Card>
  );
}
