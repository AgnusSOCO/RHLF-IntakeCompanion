import { useEffect, useRef, useState } from "react";
import { ArrowDown, Search } from "lucide-react";
import { cn, formatClock } from "../lib/utils";
import type { Speaker, TranscriptSegment } from "../lib/types";

interface Interim {
  text: string;
  language?: string;
}

interface Turn {
  speaker: Speaker;
  segments: TranscriptSegment[];
  interims: Interim[];
}

const LISTENING_BAR_HEIGHTS = [5, 10, 7, 12, 6];

function callerInitials(callerName?: string) {
  const parts = callerName?.trim().split(/\s+/).filter(Boolean) ?? [];
  const initials = parts
    .map((part) => Array.from(part)[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return initials || "C";
}

function appendInterim(turns: Turn[], speaker: Speaker, interim?: Interim) {
  if (!interim?.text) return;
  const last = turns[turns.length - 1];
  if (last?.speaker === speaker) {
    last.interims.push(interim);
  } else {
    turns.push({ speaker, segments: [], interims: [interim] });
  }
}

function groupTurns(
  segments: TranscriptSegment[],
  interim: Partial<Record<Speaker, Interim>>
): Turn[] {
  const turns: Turn[] = [];

  for (const segment of segments) {
    const last = turns[turns.length - 1];
    if (last?.speaker === segment.speaker) {
      last.segments.push(segment);
    } else {
      turns.push({ speaker: segment.speaker, segments: [segment], interims: [] });
    }
  }

  // Keep the existing transcript's ordering semantics when both channels have
  // interim text at once: caller first, then agent.
  appendInterim(turns, "caller", interim.caller);
  appendInterim(turns, "agent", interim.agent);

  return turns;
}

function TranscriptTurn({ turn, callerName }: { turn: Turn; callerName?: string }) {
  const isCaller = turn.speaker === "caller";
  const displayName = isCaller ? callerName?.trim() || "Caller" : "You";
  const finalText = turn.segments
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ");
  const interimText = turn.interims
    .map((interim) => interim.text.trim())
    .filter(Boolean)
    .join(" ");
  const firstTs = turn.segments[0]?.ts;

  return (
    <li className="flex gap-2.5">
      <div
        className={cn(
          "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-[8.5px] font-bold",
          isCaller ? "bg-gold-100 text-gold-700" : "bg-zinc-200 text-zinc-600"
        )}
        aria-hidden
      >
        {isCaller ? callerInitials(callerName) : "AR"}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[12px] font-semibold text-zinc-700">{displayName}</span>
          {firstTs !== undefined && (
            <time className="shrink-0 text-[10px] tabular-nums text-zinc-400">
              {formatClock(firstTs)}
            </time>
          )}
        </div>
        <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-zinc-800">
          {finalText}
          {finalText && interimText ? " " : ""}
          {interimText && <span className="italic text-zinc-400">{interimText}</span>}
        </p>
      </div>
    </li>
  );
}

function ListeningWaveform() {
  return (
    <span className="audio-bars active text-emerald-500" aria-hidden>
      {LISTENING_BAR_HEIGHTS.map((height, index) => (
        <span key={index} style={{ height, animationDelay: `${index * 0.13}s` }} />
      ))}
    </span>
  );
}

export function TranscriptRail({
  segments,
  interim = {},
  callActive,
  callerName,
}: {
  segments: TranscriptSegment[];
  interim?: Partial<Record<Speaker, Interim>>;
  callActive: boolean;
  callerName?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  useEffect(() => {
    const el = ref.current;
    if (el && pinned) el.scrollTop = el.scrollHeight;
  }, [segments, interim, pinned]);

  const jump = () => {
    const el = ref.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setPinned(true);
  };

  const turns = groupTurns(segments, interim);
  const empty = turns.length === 0;

  return (
    <section className="flex h-full min-h-0 w-full flex-col bg-white" aria-label="Live transcript">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-100 px-4">
        <h2 className="text-[13px] font-semibold text-zinc-800">Live transcript</h2>
        <button
          type="button"
          title="Search transcript"
          aria-label="Search transcript"
          className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600"
        >
          <Search className="h-4 w-4" />
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={ref} onScroll={onScroll} className="scroll-slim min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {empty ? (
            <div className="flex h-full items-center justify-center px-6 text-center">
              <p className="text-[12px] text-zinc-400">Transcript appears here during a call</p>
            </div>
          ) : (
            <ol className="flex flex-col gap-5 pb-2">
              {turns.map((turn, index) => (
                <TranscriptTurn
                  key={turn.segments[0] ? `turn-${turn.segments[0].id}` : `interim-${turn.speaker}-${index}`}
                  turn={turn}
                  callerName={callerName}
                />
              ))}
            </ol>
          )}
        </div>

        {!pinned && !empty && (
          <button
            type="button"
            onClick={jump}
            className="fade-in absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-[11px] font-medium text-zinc-600 shadow-md hover:bg-zinc-50"
          >
            <ArrowDown className="h-3 w-3" />
            Jump to latest
          </button>
        )}
      </div>

      {callActive && (
        <div
          className="flex h-11 shrink-0 items-center gap-2 border-t border-zinc-100 px-5"
          role="status"
          aria-live="polite"
        >
          <ListeningWaveform />
          <span className="text-[11px] font-medium text-emerald-600">Listening</span>
        </div>
      )}
    </section>
  );
}
