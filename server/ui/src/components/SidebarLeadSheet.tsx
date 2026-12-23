import { useEffect, useRef, useState } from "react";
import { Pencil, PencilLine } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * Dark-sidebar lead sheet: the intake fields fill themselves as extraction
 * runs, stacked label-above-value rows on the ink-950 sidebar surface.
 *
 * The editing interaction mirrors CallerCard exactly — click a filled value
 * (or the hover pencil), edit, Enter/blur commits, Escape cancels, the row
 * pulses while the correction POSTs to /api/field, and a red "not saved"
 * hint appears if the server rejects it (e.g. 409 once the call has ended).
 * Accepted corrections echo back through the live-fields stream.
 *
 * `callerNumber` is accepted for drop-in parity with CallerCard but not
 * rendered here — caller identity lives in the center-column header.
 */
const FIELDS: { id: string; label: string }[] = [
  { id: "incident_type", label: "Incident" },
  { id: "incident_date", label: "Date of incident" },
  { id: "location", label: "Location" },
  { id: "injuries", label: "Injuries" },
  { id: "insurance", label: "Insurance" },
  { id: "caller_language_preference", label: "Preferred language" },
];

export function SidebarLeadSheet({
  fields,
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

  return (
    <section className="border-b border-white/10 px-5 py-4">
      <div className="mb-2.5 flex items-center">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
          Lead sheet
        </span>
        {canEdit && (
          <span className="ml-auto" title="Click a field to correct">
            <PencilLine className="h-3.5 w-3.5 text-zinc-600" />
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2.5">
        {FIELDS.map((f) => {
          const v = fields[f.id] ?? "";
          const editing = editingKey === f.id;
          const editable = canEdit && !editing && v.length > 0;
          const err = errorKey === f.id;
          return (
            <div
              key={f.id}
              className={cn("group min-w-0", savingKeys.has(f.id) && "animate-pulse")}
            >
              <span className="block text-[10px] font-medium uppercase tracking-wider text-zinc-500">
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
                  className="mt-0.5 w-full rounded border border-gold-500/50 bg-white/10 px-1.5 py-0.5 text-[13px] text-zinc-100 focus:outline-none focus:ring-1 focus:ring-gold-500/40"
                />
              ) : (
                <div className="mt-0.5 flex items-center gap-1.5">
                  <span
                    title={v || undefined}
                    onClick={editable ? () => startEdit(f.id, v) : undefined}
                    className={cn(
                      "-ml-1 min-w-0 flex-1 truncate rounded border border-transparent px-1 py-0.5 text-[13px] leading-snug",
                      v ? "text-zinc-100" : "text-zinc-600",
                      editable && "cursor-text hover:border-white/10 hover:bg-white/5",
                      flash.has(f.id) && "field-flash"
                    )}
                  >
                    {v || "—"}
                  </span>
                  {err ? (
                    <span
                      className={cn(
                        "shrink-0 text-[9px] font-medium text-red-400 transition-opacity duration-500",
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
                      className="shrink-0 rounded p-0.5 text-zinc-500 opacity-0 transition-opacity hover:text-zinc-300 group-hover:opacity-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
