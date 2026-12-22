import { useEffect, useRef, useState } from "react";
import { ClipboardList, Pencil, PencilLine } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * Live caller card: the intake lead sheet fills itself as extraction runs.
 * Agents can correct any filled field inline — click the value (or the
 * hover pencil), edit, Enter/blur commits, Escape cancels. Corrections
 * POST to the server, which treats them as authoritative (extraction never
 * reverts them) and broadcasts them back, so accepted edits re-render
 * through the normal live-fields flow.
 */
const FIELDS: { id: string; label: string }[] = [
  { id: "caller_name", label: "Caller" },
  { id: "contact", label: "Contact" },
  { id: "incident_type", label: "Incident" },
  { id: "incident_date", label: "When" },
  { id: "location", label: "Where" },
  { id: "injuries", label: "Injuries" },
  { id: "insurance", label: "Insurance" },
];

export function CallerCard({
  fields,
  callActive,
  callerNumber,
  extensionId,
  token,
}: {
  fields: Record<string, string>;
  callActive: boolean;
  callerNumber?: string;
  extensionId?: string;
  token?: string;
}) {
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [savingKeys, setSavingKeys] = useState<ReadonlySet<string>>(new Set());
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [errorFading, setErrorFading] = useState(false);
  const prev = useRef<Record<string, string>>({});
  // Guards the active edit session so Enter/blur can't double-commit and
  // Escape can't be undone by a trailing blur event.
  const session = useRef<{ key: string; done: boolean } | null>(null);
  const errorTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const canEdit = Boolean(extensionId && token);

  // Flash a field green for a moment when the AI fills/changes it.
  useEffect(() => {
    const changed = Object.entries(fields)
      .filter(([k, v]) => v && prev.current[k] !== v)
      .map(([k]) => k);
    prev.current = fields;
    if (!changed.length) return;
    setFlash(new Set(changed));
    const t = setTimeout(() => setFlash(new Set()), 1600);
    return () => clearTimeout(t);
  }, [fields]);

  // Don't leave error-hint timers running past unmount. Read the ref at
  // cleanup time — showError swaps in a fresh array after each failure.
  useEffect(() => {
    return () => {
      errorTimers.current.forEach(clearTimeout);
    };
  }, []);

  const showError = (key: string) => {
    errorTimers.current.forEach(clearTimeout);
    errorTimers.current = [];
    setErrorKey(key);
    setErrorFading(false);
    // Visible for ~2s total, fading out over the final half second.
    errorTimers.current.push(setTimeout(() => setErrorFading(true), 1500));
    errorTimers.current.push(
      setTimeout(() => {
        setErrorKey(null);
        setErrorFading(false);
      }, 2000)
    );
  };

  const saveField = async (key: string, val: string) => {
    if (!extensionId || !token) return;
    setSavingKeys((p) => new Set(p).add(key));
    try {
      const q = new URLSearchParams({ extensionId, token });
      const res = await fetch(`/api/field?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ field: key, value: val }),
      });
      // 409 = no live call active anymore; anything non-OK means the
      // correction didn't stick.
      if (!res.ok) showError(key);
    } catch {
      showError(key);
    } finally {
      setSavingKeys((p) => {
        const n = new Set(p);
        n.delete(key);
        return n;
      });
    }
  };

  const startEdit = (key: string, current: string) => {
    if (!canEdit || !current) return;
    session.current = { key, done: false };
    setDraft(current);
    setEditingKey(key);
  };

  const cancelEdit = () => {
    if (session.current) session.current.done = true;
    session.current = null;
    setEditingKey(null);
  };

  const commitEdit = () => {
    const s = session.current;
    if (!s || s.done) return;
    s.done = true;
    session.current = null;
    setEditingKey(null);
    void saveField(s.key, draft.trim());
  };

  const value = (id: string) =>
    fields[id] ?? (id === "contact" ? callerNumber ?? "" : "");
  const hasAny = FIELDS.some((f) => value(f.id));
  if (!callActive && !hasAny) return null;

  return (
    <section className="border-b border-zinc-200 bg-white px-4 py-2.5">
      <div className="mb-1.5 flex items-center gap-2">
        <ClipboardList className="h-3.5 w-3.5 text-zinc-400" />
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
          Lead sheet
        </span>
        {canEdit && (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-zinc-400">
            <PencilLine className="h-3 w-3" />
            click a field to correct
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
        {FIELDS.map((f) => {
          const v = value(f.id);
          const editing = editingKey === f.id;
          const editable = canEdit && !editing && v.length > 0;
          const err = errorKey === f.id;
          return (
            <div
              key={f.id}
              className={cn(
                "group flex min-w-0 items-baseline gap-1.5",
                savingKeys.has(f.id) && "animate-pulse"
              )}
            >
              <span className="w-14 shrink-0 text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                {f.label}
              </span>
              {editing ? (
                <input
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onBlur={commitEdit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitEdit();
                    else if (e.key === "Escape") cancelEdit();
                  }}
                  className="min-w-0 flex-1 rounded border border-sky-300 bg-white px-1 py-0.5 text-[11.5px] text-zinc-800 focus:outline-none focus:ring-2 focus:ring-sky-100"
                />
              ) : (
                <>
                  <span
                    title={v || undefined}
                    onClick={editable ? () => startEdit(f.id, v) : undefined}
                    className={cn(
                      "min-w-0 flex-1 truncate rounded border border-transparent px-1 py-0.5 text-[12px]",
                      v ? "text-zinc-800" : "text-zinc-300",
                      editable && "cursor-text hover:border-zinc-200",
                      flash.has(f.id) && "field-flash"
                    )}
                  >
                    {v || "—"}
                  </span>
                  {err ? (
                    <span
                      className={cn(
                        "shrink-0 text-[9px] font-medium text-red-500 transition-opacity duration-500",
                        errorFading && "opacity-0"
                      )}
                    >
                      not saved
                    </span>
                  ) : editable ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      title="Correct this field"
                      onClick={() => startEdit(f.id, v)}
                      className="shrink-0 self-center rounded p-0.5 text-zinc-400 opacity-0 transition-opacity hover:text-zinc-600 group-hover:opacity-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  ) : null}
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
