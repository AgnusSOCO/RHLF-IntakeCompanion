import { useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Clock,
  Mail,
  MessageSquare,
  Phone,
  ShieldAlert,
  X,
} from "lucide-react";
import { cn, formatDuration } from "../lib/utils";
import type { AnalyticsEvent, FollowupTaskView, QaEvidenceItem } from "../lib/types";

/* ---- Humanizers --------------------------------------------------------- */

/** "no-outcome-promise" → "Outcome promise"; "recording-disclosure" → "Recording disclosure". */
function humanizeGate(gate: string): string {
  const words = gate.replace(/^no-/, "").split("-").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const DISPOSITION_LABELS: Record<string, string> = {
  signed: "Signed",
  "consultation-booked": "Consultation booked",
  "callback-scheduled": "Callback scheduled",
  "needs-followup": "Needs follow-up",
  "not-qualified": "Not qualified",
  "declined-with-care": "Declined with care",
  "existing-client": "Existing client",
  "spam-or-wrong-number": "Spam or wrong number",
  "dropped-unknown": "Dropped / unknown",
  incomplete: "Incomplete",
};

function humanizeDisposition(d: string): string {
  if (DISPOSITION_LABELS[d]) return DISPOSITION_LABELS[d];
  const words = d.split("-").join(" ").replace(/\bfollowup\b/g, "follow-up");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Epoch ms → wall-clock "2:34 PM" (evidence anchors are absolute, not call offsets). */
function timeOfDay(epochMs: number): string {
  const d = new Date(epochMs);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

/** Cadence offsets are nominal: sub-day in minutes/hours, then day boundaries. */
function humanizeOffset(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "now";
  if (minutes < 60) return `in ${Math.round(minutes)}min`;
  if (minutes < 1440) return `in ${Math.round(minutes / 60)}h`;
  return `day ${Math.round(minutes / 1440)}`;
}

/** Seconds with one decimal under 10s, integer above. */
function fmtSeconds(ms: number): string {
  const s = ms / 1000;
  return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
}

/* ---- Tone maps ------------------------------------------------------------ */

const OUTCOME_META = {
  pass: {
    label: "Pass",
    score: "text-emerald-600",
    tile: "border-emerald-200 bg-emerald-50",
    badge: "border-emerald-300 bg-emerald-50 text-emerald-700",
    accent: "border-l-emerald-500",
  },
  review: {
    label: "Review",
    score: "text-amber-600",
    tile: "border-amber-200 bg-amber-50",
    badge: "border-amber-300 bg-amber-50 text-amber-700",
    accent: "border-l-amber-400",
  },
  fail: {
    label: "Fail",
    score: "text-red-600",
    tile: "border-red-200 bg-red-50",
    badge: "border-red-300 bg-red-50 text-red-700",
    accent: "border-l-red-500",
  },
} as const;

/** Dimension bar coloring: same 70/55 bands as the total-score outcome bands. */
function scoreTone(score: number): { bar: string; text: string } {
  if (score >= 70) return { bar: "bg-emerald-500", text: "text-emerald-600" };
  if (score >= 55) return { bar: "bg-amber-400", text: "text-amber-600" };
  return { bar: "bg-rose-500", text: "text-rose-600" };
}

const DIM_ORDER = ["compliance", "discovery", "conversion", "empathy", "process"] as const;
const DIM_LABELS: Record<(typeof DIM_ORDER)[number], string> = {
  compliance: "Compliance",
  discovery: "Discovery & coverage",
  conversion: "Conversion",
  empathy: "Empathy",
  process: "Process",
};

const CONFIDENCE_CLS: Record<string, string> = {
  high: "border-emerald-300 bg-emerald-50 text-emerald-700",
  medium: "border-amber-300 bg-amber-50 text-amber-700",
  low: "border-zinc-300 bg-zinc-100 text-zinc-500",
};

const CHANNEL_META: Record<
  FollowupTaskView["channel"],
  { Icon: typeof Phone; label: string; cls: string }
> = {
  call: { Icon: Phone, label: "Call", cls: "text-sky-600" },
  sms: { Icon: MessageSquare, label: "Text", cls: "text-emerald-600" },
  email: { Icon: Mail, label: "Email", cls: "text-violet-600" },
};

/* ---- Small pieces --------------------------------------------------------- */

/**
 * Verbatim evidence — the product differentiator. Italic quote in curly
 * quotes, anchored to its wall-clock moment when the timestamp is present.
 */
function EvidenceQuote({
  evidence,
  className,
}: {
  evidence?: QaEvidenceItem;
  className?: string;
}) {
  if (!evidence || (!evidence.quote && !Number.isFinite(evidence.at))) return null;
  return (
    <p className={cn("text-[10.5px] italic leading-snug text-zinc-500", className)}>
      {evidence.quote ? `“${evidence.quote}”` : null}
      {Number.isFinite(evidence.at) && (
        <span className="not-italic text-[9.5px] text-zinc-400"> · {timeOfDay(evidence.at)}</span>
      )}
    </p>
  );
}

function SectionHeader({
  title,
  open,
  onToggle,
  hint,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  hint?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full items-center gap-1.5 px-3.5 py-2 text-left transition-colors hover:bg-zinc-50"
    >
      <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
        {title}
      </span>
      {hint}
      <ChevronDown
        className={cn(
          "ml-auto h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200",
          open && "rotate-180"
        )}
      />
    </button>
  );
}

function MetricStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1.5">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-zinc-400">{label}</div>
      <div className="mt-0.5 text-[12.5px] font-semibold tabular-nums leading-none text-zinc-800">
        {value}
      </div>
      {sub && <div className="mt-0.5 text-[9px] leading-none text-zinc-400">{sub}</div>}
    </div>
  );
}

/* ---- Main component ------------------------------------------------------- */

/**
 * Post-call review panel — auto-QA scorecard, disposition classification and
 * follow-up cadence, dense enough for the narrow sidebar. Pure presentational;
 * section collapse toggles are the only state. `extensionId`/`token` are part
 * of the props contract (the orchestrator passes them everywhere) but unused
 * here — nothing in this panel hits the network.
 */
export function PostCallReview({
  analytics,
  extensionId: _extensionId,
  token: _token,
}: {
  analytics: Omit<AnalyticsEvent, "type">;
  extensionId: string;
  token: string;
}) {
  const { qa, convMetrics, disposition, followups } = analytics;

  const failedGates = qa.gates.filter((g) => !g.passed);
  // The first visible content section starts expanded — failed compliance
  // gates when present (they must never hide behind a tap), else dimensions.
  const firstKey = failedGates.length > 0 ? "gates" : "dimensions";
  const [open, setOpen] = useState<Record<string, boolean>>({
    gates: firstKey === "gates",
    dimensions: firstKey === "dimensions",
    outcome: false,
    followups: false,
    metrics: false,
  });
  const [openDim, setOpenDim] = useState<string | null>(null);

  const toggle = (key: string) => setOpen((s) => ({ ...s, [key]: !s[key] }));
  const meta = OUTCOME_META[qa.outcome];

  const reasons = disposition.reasons ?? [];
  const shownReasons = reasons.slice(0, 3);

  return (
    <article
      className={cn(
        "card-in rounded-lg border border-zinc-200 border-l-2 bg-white shadow-sm",
        meta.accent
      )}
    >
      {/* ---- QA score header (always visible) ---- */}
      <div className="flex items-center gap-2.5 px-3.5 py-3">
        <div
          className={cn(
            "grid h-11 w-11 shrink-0 place-items-center rounded-lg border",
            meta.tile
          )}
          title={`QA score ${Math.round(qa.totalScore)} / 100`}
        >
          <span className={cn("text-lg font-bold tabular-nums leading-none tracking-tight", meta.score)}>
            {Math.round(qa.totalScore)}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-[13px] font-semibold text-zinc-900">Post-call review</h3>
            <span
              className={cn(
                "rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
                meta.badge
              )}
            >
              {meta.label}
            </span>
          </div>
          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-zinc-500">
            <Clock className="h-3 w-3 text-zinc-400" />
            <span className="tabular-nums">{formatDuration(qa.durationMs)}</span>
            <span className="text-zinc-300">·</span>
            auto-QA scorecard
          </p>
        </div>
      </div>

      {/* ---- Gates — only when something failed; silent when clean ---- */}
      {failedGates.length > 0 && (
        <section className="border-t border-zinc-100">
          <SectionHeader
            title="Compliance gates"
            open={!!open.gates}
            onToggle={() => toggle("gates")}
            hint={
              <span className="rounded-full border border-red-200 bg-red-50 px-1.5 py-px text-[9px] font-semibold text-red-700">
                {failedGates.length} failed
              </span>
            }
          />
          {open.gates && (
            <div className="space-y-1.5 px-3.5 pb-3">
              {failedGates.map((g) => (
                <div
                  key={g.gate}
                  className="rounded-md border border-red-200 bg-red-50/70 px-2.5 py-2"
                >
                  <div className="flex items-center gap-1.5">
                    <ShieldAlert className="h-3 w-3 shrink-0 text-red-600" />
                    <span className="text-[11.5px] font-semibold text-red-800">
                      {humanizeGate(g.gate)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-red-700/90">{g.detail}</p>
                  <EvidenceQuote evidence={g.evidence} className="mt-1 text-[11px] text-zinc-600" />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ---- Dimensions — 5 scored rows, tap to expand findings ---- */}
      <section className="border-t border-zinc-100">
        <SectionHeader
          title="Dimensions"
          open={!!open.dimensions}
          onToggle={() => toggle("dimensions")}
        />
        {open.dimensions && (
          <div className="space-y-0.5 px-3.5 pb-3">
            {DIM_ORDER.map((key) => {
              const dim = qa.dimensions[key];
              const tone = scoreTone(dim.score);
              const expanded = openDim === key;
              const score = Math.round(dim.score);
              return (
                <div
                  key={key}
                  className={cn(
                    "rounded-md border transition-colors",
                    expanded ? "border-zinc-200 bg-zinc-50/80" : "border-transparent"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setOpenDim(expanded ? null : key)}
                    aria-expanded={expanded}
                    className="flex w-full items-center gap-2 px-1.5 py-1.5 text-left"
                  >
                    <span className="w-[112px] shrink-0 truncate text-[11px] font-medium text-zinc-700">
                      {DIM_LABELS[key]}
                    </span>
                    <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-zinc-100">
                      <span
                        className={cn("block h-full rounded-full", tone.bar)}
                        style={{ width: `${Math.max(2, Math.min(100, score))}%` }}
                      />
                    </span>
                    <span
                      className={cn(
                        "w-7 shrink-0 text-right text-[11px] font-semibold tabular-nums",
                        tone.text
                      )}
                    >
                      {score}
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-3 w-3 shrink-0 text-zinc-300 transition-transform duration-200",
                        expanded && "rotate-180 text-zinc-500"
                      )}
                    />
                  </button>
                  {expanded && (
                    <ul className="space-y-1.5 px-2.5 pb-2 pt-0.5">
                      {dim.findings.length === 0 && (
                        <li className="text-[10.5px] italic text-zinc-400">
                          No findings recorded.
                        </li>
                      )}
                      {dim.findings.map((f, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          {f.positive ? (
                            <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" />
                          ) : (
                            <X className="mt-0.5 h-3 w-3 shrink-0 text-rose-600" />
                          )}
                          <div className="min-w-0 flex-1">
                            <span className="text-[11px] leading-snug text-zinc-700">{f.text}</span>
                            <EvidenceQuote evidence={f.evidence} className="mt-0.5" />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ---- Outcome classification ---- */}
      <section className="border-t border-zinc-100">
        <SectionHeader
          title="Outcome"
          open={!!open.outcome}
          onToggle={() => toggle("outcome")}
          hint={
            <span className="text-[10px] font-medium text-zinc-400">
              {humanizeDisposition(disposition.disposition)}
            </span>
          }
        />
        {open.outcome && (
          <div className="px-3.5 pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12.5px] font-semibold text-zinc-900">
                {humanizeDisposition(disposition.disposition)}
              </span>
              <span
                className={cn(
                  "rounded-full border px-1.5 py-px text-[9.5px] font-semibold uppercase tracking-wide",
                  CONFIDENCE_CLS[disposition.confidence] ?? CONFIDENCE_CLS.low
                )}
                title="Classifier confidence"
              >
                {disposition.confidence}
              </span>
            </div>
            {shownReasons.length > 0 && (
              <ul className="mt-1.5 space-y-0.5">
                {shownReasons.map((r, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-[11px] leading-snug text-zinc-600">
                    <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-zinc-300" />
                    {r}
                  </li>
                ))}
                {reasons.length > shownReasons.length && (
                  <li className="pl-2.5 text-[10px] italic text-zinc-400">
                    +{reasons.length - shownReasons.length} more
                  </li>
                )}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* ---- Follow-up plan — only when a cadence exists ---- */}
      {followups && followups.tasks.length > 0 && (
        <section className="border-t border-zinc-100">
          <SectionHeader
            title="Follow-up plan"
            open={!!open.followups}
            onToggle={() => toggle("followups")}
            hint={
              <span className="rounded-full border border-zinc-200 bg-zinc-50 px-1.5 py-px text-[9px] font-semibold text-zinc-500">
                {followups.totalAttempts} attempt{followups.totalAttempts === 1 ? "" : "s"}
              </span>
            }
          />
          {open.followups && (
            <div className="px-3.5 pb-3">
              <ol className="space-y-1.5">
                {followups.tasks.map((t) => {
                  const ch = CHANNEL_META[t.channel] ?? CHANNEL_META.call;
                  return (
                    <li key={t.attempt} className="flex items-start gap-2">
                      <span className="mt-px grid h-4 w-4 shrink-0 place-items-center rounded-full bg-zinc-100 text-[9px] font-semibold tabular-nums text-zinc-500">
                        {t.attempt}
                      </span>
                      <span className="w-12 shrink-0 pt-px text-[10px] font-medium tabular-nums text-zinc-500">
                        {humanizeOffset(t.offsetMinutes)}
                      </span>
                      <span title={ch.label} className="mt-[3px] shrink-0">
                        <ch.Icon className={cn("h-3 w-3", ch.cls)} />
                      </span>
                      <span className="min-w-0 flex-1 text-[11px] leading-snug text-zinc-700">
                        {t.purpose}
                      </span>
                    </li>
                  );
                })}
              </ol>
              {followups.stopConditions.length > 0 && (
                <p className="mt-2 border-t border-zinc-100 pt-1.5 text-[9.5px] leading-snug text-zinc-400">
                  <span className="font-semibold uppercase tracking-wide">Stop when:</span>{" "}
                  {followups.stopConditions.join(" · ")}
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* ---- Conversation metrics ---- */}
      <section className="border-t border-zinc-100">
        <SectionHeader
          title="Conversation"
          open={!!open.metrics}
          onToggle={() => toggle("metrics")}
        />
        {open.metrics && (
          <div className="grid grid-cols-3 gap-1.5 px-3.5 pb-3">
            <MetricStat
              label="Caller talk"
              value={`${Math.round(convMetrics.callerTalkShare * 100)}%`}
              sub={
                convMetrics.callerTurns + convMetrics.agentTurns > 0
                  ? `${convMetrics.callerTurns} of ${convMetrics.callerTurns + convMetrics.agentTurns} turns`
                  : undefined
              }
            />
            <MetricStat label="Avg latency" value={fmtSeconds(convMetrics.avgResponseLatencyMs)} />
            <MetricStat
              label="Dead air"
              value={String(convMetrics.deadAirCount)}
              sub={convMetrics.deadAirCount > 0 ? `max ${fmtSeconds(convMetrics.deadAirMaxMs)}` : undefined}
            />
            <MetricStat label="Interrupts" value={String(convMetrics.agentInterrupts)} />
            <MetricStat label="Unanswered" value={String(convMetrics.unansweredMoments)} />
            <MetricStat label="Pace" value={`${Math.round(convMetrics.agentWordsPerMinute)} wpm`} />
          </div>
        )}
      </section>
    </article>
  );
}
