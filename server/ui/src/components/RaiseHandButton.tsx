import { useState } from "react";
import { Hand, Check } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * Raise-hand: one click during a live call alerts the supervisor channel
 * instantly (extension, caller, timestamp) — for "I need help on this call
 * right now" moments. Deliberately friction-free: no confirm dialog, no
 * required note — in a crisis the agent cannot spare attention.
 */
export function RaiseHandButton({
  callActive,
  sessionId,
  extensionId,
  token,
}: {
  callActive: boolean;
  sessionId?: string;
  extensionId: string;
  token: string;
}) {
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);

  if (!callActive) return null;

  const raise = () => {
    if (sending) return;
    setSending(true);
    const p = new URLSearchParams({ extensionId, token });
    fetch(`/api/raise-hand?${p}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    })
      .then((r) => {
        if (r.ok) {
          setSent(true);
          setTimeout(() => setSent(false), 4000);
        }
      })
      .catch(() => {})
      .finally(() => setSending(false));
  };

  return (
    <button
      onClick={raise}
      title="Alert a supervisor about this call"
      className={cn(
        "flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors",
        sent
          ? "border-emerald-300 bg-emerald-50 text-emerald-700"
          : "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100"
      )}
    >
      {sent ? <Check className="h-3 w-3" /> : <Hand className="h-3 w-3" />}
      {sent ? "Supervisor notified" : "Raise hand"}
    </button>
  );
}
