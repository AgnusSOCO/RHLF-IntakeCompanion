import { useEffect, useState, type ReactNode } from "react";
import { Pause, Play } from "lucide-react";
import { cn } from "../lib/utils";

const HEADER_BAR_HEIGHTS = [5, 9, 7, 12, 8, 10, 6];

function callerInitials(callerName?: string) {
  const parts = callerName?.trim().split(/\s+/).filter(Boolean) ?? [];
  const initials = parts
    .map((part) => Array.from(part)[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return initials || "C";
}

function formatElapsed(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function HeaderWaveform({ active }: { active: boolean }) {
  return (
    <span className={cn("audio-bars text-gold-500/60", active && "active")} aria-hidden>
      {HEADER_BAR_HEIGHTS.map((height, index) => (
        <span key={index} style={{ height, animationDelay: `${index * 0.11}s` }} />
      ))}
    </span>
  );
}

export function CallerHeader({
  active,
  callerNumber,
  callerName,
  startedAt,
  paused,
  onPause,
  speaking,
  handoff,
  endCall,
  actions,
}: {
  active: boolean;
  callerNumber?: string;
  callerName?: string;
  startedAt?: number;
  paused: boolean;
  onPause: (paused: boolean) => void;
  /** Live speech activity from the assistant stream. When omitted, the decorative
   * waveform animates whenever the call is active and unpaused. */
  speaking?: boolean;
  handoff?: ReactNode;
  endCall?: ReactNode;
  /** Compatibility slot for orchestrators that compose all trailing call actions
   * into a single node instead of using the separate handoff/endCall slots. */
  actions?: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (!active) {
    return (
      <header className="flex h-14 shrink-0 items-center border-b border-zinc-200 bg-white px-5">
        <span className="text-[12px] font-medium text-zinc-400">No active call</span>
      </header>
    );
  }

  const trimmedCallerName = callerName?.trim();
  const displayName = trimmedCallerName || callerNumber || "Unknown caller";
  const secondaryNumber = callerNumber && callerNumber !== displayName ? callerNumber : undefined;
  const elapsed = startedAt ? now - startedAt : 0;

  return (
    <header className="flex h-14 shrink-0 items-center border-b border-zinc-200 bg-white px-5">
      <div className="flex min-w-0 flex-1 items-center">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gold-100 text-[11px] font-bold text-gold-700" aria-hidden>
          {callerInitials(trimmedCallerName)}
        </div>
        <div className="ml-2.5 min-w-0">
          <div className="truncate text-[15px] font-semibold leading-tight text-zinc-900">
            {displayName}
          </div>
          {secondaryNumber && (
            <div className="mt-0.5 truncate text-[12px] leading-tight tabular-nums text-zinc-500">
              {secondaryNumber}
            </div>
          )}
        </div>

        <div className="ml-6 flex shrink-0 items-center gap-2">
          <HeaderWaveform active={!paused && (speaking ?? true)} />
          <span className="text-[13px] tabular-nums text-zinc-700">{formatElapsed(elapsed)}</span>
        </div>
      </div>

      <div className="ml-4 flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => onPause(!paused)}
          aria-pressed={paused}
          title={paused ? "Resume transcription" : "Pause transcription"}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
        >
          {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          {paused ? "Resume" : "Pause"}
        </button>
        {actions ?? (
          <>
            {handoff}
            {endCall}
          </>
        )}
      </div>
    </header>
  );
}
