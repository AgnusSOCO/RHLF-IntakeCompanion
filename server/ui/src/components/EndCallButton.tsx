import { useState } from "react";
import { PhoneOff } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * Manual wrap-up: ends the ASSIST session (summary + analytics finalize as if
 * the telephony webhook had arrived). It does not hang up the phone — that
 * stays in RingCentral. The honest framing lives in the confirm copy: this is
 * a resilience control for when the webhook lags, or the agent is done
 * assisting and wants the wrap-up now.
 */
export function EndCallButton({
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
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!callActive) return null;

  const end = async () => {
    if (ending) return;
    const ok = window.confirm(
      "Wrap up this call in the assistant?\n\n" +
        "This does NOT hang up the phone — end the call in RingCentral as usual. " +
        "The summary and review will generate now."
    );
    if (!ok) return;
    setEnding(true);
    setFailed(false);
    try {
      const params = new URLSearchParams({ extensionId, token });
      const res = await fetch(`/api/call-end?${params}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      if (!res.ok) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setEnding(false);
    }
  };

  return (
    <button
      onClick={end}
      disabled={ending}
      title={failed ? "Wrap-up failed — the call may have already ended" : "Wrap up this call in the assistant (does not hang up)"}
      className={cn(
        "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors",
        failed
          ? "bg-zinc-200 text-zinc-500"
          : "bg-red-600 text-white hover:bg-red-700",
        ending && "opacity-60"
      )}
    >
      <PhoneOff className="h-3.5 w-3.5" />
      {ending ? "Wrapping…" : failed ? "Retry wrap-up" : "End call"}
    </button>
  );
}
