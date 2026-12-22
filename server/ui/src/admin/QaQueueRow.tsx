import { useState } from "react";
import { ChevronDown, ClipboardCheck, Clock, Phone, User } from "lucide-react";
import { cn } from "../lib/utils";
import {
  clampScore,
  formatDateTime,
  formatDurationMs,
  formatTimeOfDay,
  humanize,
  qaReasonLabel,
  queueRecordDurationMs,
} from "./format";
import { QaDrilldown } from "./QaDrilldown";
import type { QaQueueRecord } from "./types";

const OUTCOME_META = {
  fail: {
    label: "FAIL",
    classes: "border-red-300 bg-red-50 text-red-700",
  },
  review: {
    label: "REVIEW",
    classes: "border-amber-300 bg-amber-50 text-amber-700",
  },
  pass: {
    label: "PASS",
    classes: "border-emerald-300 bg-emerald-50 text-emerald-700",
  },
  unscored: {
    label: "unscored",
    classes: "border-zinc-300 bg-zinc-100 text-zinc-600",
  },
} as const;

type OutcomeKey = keyof typeof OUTCOME_META;

function outcomeKey(record: QaQueueRecord): OutcomeKey {
  const outcome = record.qa?.outcome;
  return outcome === "fail" || outcome === "review" || outcome === "pass" ? outcome : "unscored";
}

function reasonChipClasses(reason: string): string {
  if (reason === "qa_gate_fail") return "border-red-300 bg-red-50 text-red-700";
  if (reason === "missed_close") return "border-amber-300 bg-amber-50 text-amber-700";
  return "border-zinc-300 bg-zinc-100 text-zinc-600";
}

/** One compact, expandable call-review row. */
export function QaQueueRow({ record }: { record: QaQueueRecord }) {
  const [open, setOpen] = useState(false);
  const outcome = OUTCOME_META[outcomeKey(record)];
  const score = clampScore(record.qa?.totalScore);
  const durationMs = queueRecordDurationMs(record);
  const reasons = Array.isArray(record.qaReasons) ? record.qaReasons.filter((r) => typeof r === "string" && r.trim()) : [];
  const dispositionAuto = humanize(record.dispositionAuto);
  const startedTitle = formatDateTime(record.startedAt);

  return (
    <article className="overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zinc-400"
      >
        <div className="flex w-[78px] shrink-0 flex-col items-start gap-1 pt-0.5">
          <span
            className={cn(
              "rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider",
              outcome.classes,
              outcome.label === "unscored" && "normal-case"
            )}
          >
            {outcome.label}
          </span>
          {score !== undefined && (
            <span className="text-[10px] text-zinc-500">
              score <span className="font-bold tabular-nums text-zinc-800">{score}</span>
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-zinc-600">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <User className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <span className="truncate font-medium text-zinc-800">
                Ext {record.extensionId || "unknown"}
              </span>
            </span>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Phone className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <span className="truncate tabular-nums">{record.callerNumber || "Unknown caller"}</span>
            </span>
            <span className="inline-flex items-center gap-1.5" title={startedTitle || undefined}>
              <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <span className="tabular-nums">{formatTimeOfDay(record.startedAt)}</span>
              {durationMs !== undefined && (
                <span className="text-zinc-400">· {formatDurationMs(durationMs)}</span>
              )}
            </span>
            {dispositionAuto && (
              <span className="inline-flex items-center gap-1.5 text-zinc-500">
                <ClipboardCheck className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                <span>auto: {dispositionAuto}</span>
              </span>
            )}
          </div>

          <div className="mt-1.5 flex flex-wrap gap-1">
            {reasons.length === 0 ? (
              <span className="rounded-full border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-[9.5px] font-medium text-zinc-600">
                reason unavailable
              </span>
            ) : (
              reasons.map((reason, index) => (
                <span
                  key={`${reason}-${index}`}
                  className={cn(
                    "rounded-full border px-1.5 py-0.5 text-[9.5px] font-medium",
                    reasonChipClasses(reason)
                  )}
                >
                  {qaReasonLabel(reason)}
                </span>
              ))
            )}
          </div>
        </div>

        <ChevronDown
          className={cn("mt-1 h-4 w-4 shrink-0 text-zinc-400 transition-transform", open && "rotate-180")}
        />
      </button>

      {open && <QaDrilldown record={record} />}
    </article>
  );
}
