import { useState, type ComponentType, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Circle,
  ClipboardList,
  FileText,
  Flag,
  Gauge,
  MessageSquareText,
  ShieldAlert,
  Target,
} from "lucide-react";
import { cn } from "../lib/utils";
import {
  clampScore,
  formatSecondsFromMs,
  formatSharePercent,
  formatTimeWithSeconds,
  formatWeight,
  formatWholeNumber,
  humanize,
  isFiniteNumber,
  sentenceCase,
} from "./format";
import type {
  AdminConversionSignals,
  AdminConvMetrics,
  AdminFollowupPlan,
  AdminQaDimension,
  AdminQaEvidence,
  AdminQaGate,
  AdminQaResult,
  AdminTranscriptEntry,
  QaQueueRecord,
} from "./types";

function arrayOf<T>(value: T[] | undefined | null): T[] {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function DrillSection({
  title,
  icon: Icon,
  aside,
  children,
  className,
  bodyClassName,
}: {
  title: string;
  icon: ComponentType<{ className?: string }>;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("overflow-hidden rounded-lg border border-zinc-200 bg-white", className)}>
      <div className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2">
        <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        <h3 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
          {title}
        </h3>
        {aside && <div className="ml-auto text-[10px] text-zinc-400">{aside}</div>}
      </div>
      <div className={cn("px-3 py-2.5", bodyClassName)}>{children}</div>
    </section>
  );
}

function Evidence({ evidence, className }: { evidence?: AdminQaEvidence; className?: string }) {
  if (!evidence) return null;
  const quote = cleanText(evidence.quote);
  const at = isFiniteNumber(evidence.at) ? formatTimeWithSeconds(evidence.at) : "";
  if (!quote && !at) return null;
  return (
    <div className={cn("mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[10.5px]", className)}>
      {quote && <span className="italic text-zinc-600">“{quote}”</span>}
      {at && <span className="text-zinc-400">{at}</span>}
    </div>
  );
}

function PassedGateList({ gates }: { gates: AdminQaGate[] }) {
  return (
    <div className="space-y-1.5">
      {gates.map((gate, index) => (
        <div key={`${gate.gate ?? "passed-gate"}-${index}`} className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-zinc-700">
                {sentenceCase(gate.gate) || "Unnamed gate"}
              </p>
              <p className="mt-0.5 text-[10.5px] leading-snug text-zinc-500">
                {cleanText(gate.detail) || "Passed — detail unavailable."}
              </p>
              <Evidence evidence={gate.evidence} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function FailedGates({ qa }: { qa?: AdminQaResult }) {
  const [showPassed, setShowPassed] = useState(false);
  const gates = arrayOf(qa?.gates);
  const failed = gates.filter((gate) => gate && gate.passed === false);
  const passed = gates.filter((gate) => gate && gate.passed === true);

  if (!failed.length) {
    if (qa?.outcome === "fail" && gates.length === 0) {
      return (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11.5px] text-red-800">
          Outcome is recorded as <span className="font-semibold">FAIL</span>, but gate detail was not stored with this record.
        </div>
      );
    }
    if (!passed.length) return null;
    return (
      <DrillSection title="QA gates" icon={ShieldAlert} aside={`${passed.length} passed`}>
        <PassedGateList gates={passed} />
      </DrillSection>
    );
  }

  return (
    <DrillSection
      title="Failed gates"
      icon={ShieldAlert}
      aside={`${failed.length} failed`}
      className="border-red-200"
      bodyClassName="space-y-2"
    >
      {failed.map((gate, index) => (
        <div key={`${gate.gate ?? "gate"}-${index}`} className="rounded-md border border-red-200 bg-red-50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[11.5px] font-semibold text-red-800">
              {sentenceCase(gate.gate) || "Unnamed gate"}
            </span>
            <span className="rounded-full border border-red-300 bg-white px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-red-700">
              failed
            </span>
          </div>
          <p className="mt-0.5 text-[11.5px] leading-snug text-red-800">
            {cleanText(gate.detail) || "Gate detail unavailable."}
          </p>
          <Evidence evidence={gate.evidence} className="[&_span]:text-red-700 [&_span:last-child]:text-red-400" />
        </div>
      ))}

      {passed.length > 0 && (
        <div className="border-t border-red-100 pt-2">
          <button
            type="button"
            aria-expanded={showPassed}
            onClick={() => setShowPassed((value) => !value)}
            className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[10px] font-medium text-zinc-500 transition-colors hover:bg-white hover:text-zinc-700"
          >
            <ChevronDown className={cn("h-3 w-3 transition-transform", showPassed && "rotate-180")} />
            {showPassed ? "Hide" : "Show"} {passed.length} passed gate{passed.length === 1 ? "" : "s"}
          </button>
          {showPassed && <div className="mt-1.5"><PassedGateList gates={passed} /></div>}
        </div>
      )}
    </DrillSection>
  );
}

const DIMENSION_ORDER = ["compliance", "discovery", "conversion", "empathy", "process"];

function orderedDimensions(dimensions: AdminQaResult["dimensions"]): [string, AdminQaDimension][] {
  const entries = Object.entries(dimensions ?? {}).filter(
    (entry): entry is [string, AdminQaDimension] => Boolean(entry[1])
  );
  return entries.sort(([a], [b]) => {
    const ai = DIMENSION_ORDER.indexOf(a);
    const bi = DIMENSION_ORDER.indexOf(b);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.localeCompare(b);
  });
}

function scoreClasses(score: number | undefined) {
  if (score === undefined) {
    return { bar: "bg-zinc-300", text: "text-zinc-500" };
  }
  if (score < 55) return { bar: "bg-red-500", text: "text-red-700" };
  if (score < 70) return { bar: "bg-amber-500", text: "text-amber-700" };
  return { bar: "bg-emerald-500", text: "text-emerald-700" };
}

function DimensionRow({ name, dimension }: { name: string; dimension: AdminQaDimension }) {
  const [open, setOpen] = useState(false);
  const score = clampScore(dimension.score);
  const classes = scoreClasses(score);
  const findings = arrayOf(dimension.findings);
  const weight = formatWeight(dimension.weight);

  return (
    <div className="rounded-md border border-zinc-200 bg-white">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zinc-400"
      >
        <span className="w-24 shrink-0 truncate text-[11.5px] font-medium text-zinc-800" title={sentenceCase(name)}>
          {sentenceCase(name) || "Dimension"}
        </span>
        <div className="h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-zinc-100">
          <div
            className={cn("h-full rounded-full", classes.bar)}
            style={{ width: `${score ?? 0}%` }}
          />
        </div>
        <span className={cn("w-8 shrink-0 text-right text-[11.5px] font-bold tabular-nums", classes.text)}>
          {score ?? "—"}
        </span>
        <span className="hidden shrink-0 text-[9.5px] text-zinc-400 sm:inline">
          {weight || `${findings.length} finding${findings.length === 1 ? "" : "s"}`}
        </span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="border-t border-zinc-100 px-3 py-2">
          {findings.length === 0 ? (
            <p className="text-[10.5px] text-zinc-400">No findings recorded for this dimension.</p>
          ) : (
            <ul className="space-y-2">
              {findings.map((finding, index) => {
                const positive = finding.positive === true;
                const known = typeof finding.positive === "boolean";
                const Icon = known ? (positive ? CheckCircle2 : AlertTriangle) : Circle;
                return (
                  <li key={index} className="flex items-start gap-2">
                    <Icon
                      className={cn(
                        "mt-0.5 h-3.5 w-3.5 shrink-0",
                        positive ? "text-emerald-600" : known ? "text-red-600" : "text-zinc-400"
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11.5px] leading-snug text-zinc-700">
                        {cleanText(finding.text) || "Finding detail unavailable."}
                      </p>
                      <Evidence evidence={finding.evidence} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Dimensions({ qa }: { qa?: AdminQaResult }) {
  const dimensions = orderedDimensions(qa?.dimensions);
  if (!dimensions.length) return null;
  return (
    <DrillSection
      title="QA dimensions"
      icon={Gauge}
      aside={isFiniteNumber(qa?.totalScore) ? `total ${Math.round(qa.totalScore)}` : undefined}
      bodyClassName="space-y-1.5"
    >
      {dimensions.map(([name, dimension]) => (
        <DimensionRow key={name} name={name} dimension={dimension} />
      ))}
    </DrillSection>
  );
}

function StatTile({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-2" title={hint}>
      <div className="text-[9px] font-semibold uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-zinc-800">{value}</div>
    </div>
  );
}

function uniqueHumanValues(values: unknown[]): string[] {
  return [...new Set(values.map((value) => humanize(value)).filter((value) => value.length > 0))];
}

function ConversionSignals({ conversion }: { conversion?: AdminConversionSignals }) {
  if (!conversion || typeof conversion !== "object") return null;
  const asks = arrayOf(conversion.askEvents);
  const violations = arrayOf(conversion.violations);
  const askTypes = uniqueHumanValues(asks.map((ask) => ask.type));
  const violationRules = uniqueHumanValues(violations.map((violation) => violation.rule));

  return (
    <DrillSection title="Conversion signals" icon={Target}>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
        <StatTile label="asks made" value={asks.length} hint={askTypes.length ? `Ask types: ${askTypes.join(", ")}` : undefined} />
        <StatTile label="close prompts" value={formatWholeNumber(conversion.closePrompts)} />
        <StatTile label="buying signals" value={formatWholeNumber(conversion.buyingSignals)} />
        <StatTile label="violations" value={violations.length} hint={violationRules.length ? `Rules: ${violationRules.join(", ")}` : undefined} />
        <StatTile label="disclosure given" value={conversion.disclosureGiven === true ? "yes" : "no"} />
      </div>
      {(askTypes.length > 0 || violationRules.length > 0) && (
        <div className="mt-2 flex flex-wrap gap-1">
          {askTypes.map((type) => (
            <span key={`ask-${type}`} className="rounded-full border border-emerald-300 bg-emerald-50 px-1.5 py-px text-[9.5px] font-medium text-emerald-700">
              {type} ask
            </span>
          ))}
          {violationRules.map((rule) => (
            <span key={`violation-${rule}`} className="rounded-full border border-red-300 bg-red-50 px-1.5 py-px text-[9.5px] font-medium text-red-700">
              {rule}
            </span>
          ))}
        </div>
      )}
    </DrillSection>
  );
}

function ConversationMetrics({ metrics }: { metrics?: AdminConvMetrics }) {
  if (!metrics || typeof metrics !== "object") return null;
  return (
    <DrillSection title="Conversation metrics" icon={Activity}>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <StatTile label="caller talk share" value={formatSharePercent(metrics.callerTalkShare)} />
        <StatTile label="avg response latency" value={formatSecondsFromMs(metrics.avgResponseLatencyMs)} />
        <StatTile label="unanswered moments" value={formatWholeNumber(metrics.unansweredMoments)} />
        <StatTile label="dead air count" value={formatWholeNumber(metrics.deadAirCount)} />
      </div>
    </DrillSection>
  );
}

function SummarySection({ record }: { record: QaQueueRecord }) {
  const summary = record.summary;
  const text = cleanText(summary?.summary);
  const keyMoments = arrayOf(summary?.keyMoments).filter((moment) => cleanText(moment));
  const fieldEntries =
    summary?.fields && typeof summary.fields === "object"
      ? Object.entries(summary.fields).filter(([, value]) => cleanText(value))
      : [];
  const coaching = cleanText(summary?.coaching);
  const missingFields = arrayOf(summary?.missingFields).filter((field) => cleanText(field));
  if (!text && keyMoments.length === 0 && fieldEntries.length === 0 && !coaching && missingFields.length === 0) return null;
  const nextStep = summary?.nextStep;
  const nextAction = cleanText(nextStep?.action);

  return (
    <DrillSection title="Summary" icon={FileText}>
      {text && <p className="text-[12px] leading-relaxed text-zinc-700">{text}</p>}
      {fieldEntries.length > 0 && (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-2 lg:grid-cols-3">
          {fieldEntries.map(([key, value]) => (
            <div key={key} className="min-w-0">
              <dt className="text-[9px] font-semibold uppercase tracking-wider text-zinc-500">
                {humanize(key) || "field"}
              </dt>
              <dd className="truncate text-[11px] text-zinc-800" title={value}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {missingFields.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5">
          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-600" />
          <span className="text-[10px] font-medium text-amber-800">Not collected:</span>
          {missingFields.map((field, index) => (
            <span key={`${field}-${index}`} className="rounded-full border border-amber-300 bg-white px-1.5 py-px text-[9.5px] font-medium text-amber-700">
              {humanize(field) || "unknown field"}
            </span>
          ))}
        </div>
      )}
      {coaching && (
        <p className="mt-2 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] italic text-sky-800">
          Coaching: {coaching}
        </p>
      )}
      {nextAction && (
        <div className="mt-2 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-800">
          <span className="font-semibold">Next step:</span> {nextAction}
          {(cleanText(nextStep?.owner) || cleanText(nextStep?.when)) && (
            <span className="text-sky-600">
              {" "}· {[cleanText(nextStep?.owner), cleanText(nextStep?.when)].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
      )}
      {keyMoments.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {keyMoments.map((moment, index) => (
            <li key={index} className="flex items-start gap-1.5 text-[11.5px] leading-snug text-zinc-600">
              <Flag className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
              <span>{moment}</span>
            </li>
          ))}
        </ul>
      )}
    </DrillSection>
  );
}

function speakerMeta(entry: AdminTranscriptEntry) {
  const speaker = humanize(entry.speaker) || "unknown";
  return {
    speaker,
    isAgent: speaker === "agent",
    isCaller: speaker === "caller",
  };
}

function TranscriptSection({ transcript }: { transcript?: AdminTranscriptEntry[] }) {
  const entries = arrayOf(transcript).filter((entry) => cleanText(entry.text));
  if (!entries.length) return null;
  const lastEntries = entries.slice(-10);

  return (
    <DrillSection
      title="Transcript"
      icon={MessageSquareText}
      aside={`last ${lastEntries.length} of ${entries.length}`}
      bodyClassName="p-0"
    >
      <div className="scroll-slim max-h-56 overflow-y-auto font-mono text-[10.5px] leading-relaxed">
        {lastEntries.map((entry, index) => {
          const meta = speakerMeta(entry);
          const text = cleanText(entry.text);
          return (
            <div
              key={`${entry.at ?? "entry"}-${index}`}
              className="grid grid-cols-[3.6rem_minmax(0,1fr)] gap-x-2 border-b border-zinc-100 px-2.5 py-1.5 last:border-b-0 odd:bg-zinc-50/70"
            >
              <span
                className={cn(
                  "pt-px font-semibold",
                  meta.isAgent ? "text-emerald-700" : meta.isCaller ? "text-sky-700" : "text-zinc-500"
                )}
              >
                {meta.speaker}
              </span>
              <div className="min-w-0 text-zinc-700">
                <span className="whitespace-pre-wrap break-words">{text}</span>
                {isFiniteNumber(entry.at) && (
                  <span className="ml-2 whitespace-nowrap text-[9.5px] text-zinc-400">
                    {formatTimeWithSeconds(entry.at)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </DrillSection>
  );
}

function FollowupSection({ followups }: { followups?: AdminFollowupPlan | null }) {
  if (!followups || typeof followups !== "object") return null;
  const tasks = arrayOf(followups.tasks);
  const count = isFiniteNumber(followups.totalAttempts) ? followups.totalAttempts : tasks.length;
  const channelValues = Array.isArray(followups.channels) && followups.channels.length > 0
    ? followups.channels
    : tasks.map((task) => task.channel);
  const channels = uniqueHumanValues(channelValues);

  return (
    <DrillSection title="Follow-up plan" icon={CalendarClock} aside={channels.length ? channels.join(" · ") : undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[16px] font-bold tabular-nums text-zinc-900">{count}</span>
        <span className="text-[11px] text-zinc-600">{" "}follow-up{count === 1 ? "" : "s"} planned</span>
      </div>
      {tasks.length > 0 && (
        <ul className="mt-2 space-y-1">
          {tasks.slice(0, 3).map((task, index) => (
            <li key={index} className="text-[10.5px] leading-snug text-zinc-500">
              <span className="font-medium text-zinc-700">
                Attempt {isFiniteNumber(task.attempt) ? task.attempt : index + 1}
              </span>
              {humanize(task.channel) && <span> · {humanize(task.channel)}</span>}
              {cleanText(task.purpose) && <span> — {cleanText(task.purpose)}</span>}
            </li>
          ))}
          {tasks.length > 3 && <li className="text-[10px] text-zinc-400">+{tasks.length - 3} more planned touch{tasks.length - 3 === 1 ? "" : "es"}</li>}
        </ul>
      )}
    </DrillSection>
  );
}

function FlagsSection({ flags }: { flags?: QaQueueRecord["flags"] }) {
  const list = arrayOf(flags).filter((flag) => cleanText(flag.label));
  if (!list.length) return null;
  return (
    <DrillSection title="Call flags" icon={Flag}>
      <div className="flex flex-wrap gap-1.5">
        {list.map((flag, index) => (
          <span
            key={index}
            className={cn(
              "rounded-full border px-2 py-0.5 text-[10px] font-medium",
              flag.severity === "alert"
                ? "border-red-300 bg-red-50 text-red-700"
                : "border-amber-300 bg-amber-50 text-amber-700"
            )}
          >
            {flag.label}
          </span>
        ))}
      </div>
    </DrillSection>
  );
}

function RecordDiagnostics({ record }: { record: QaQueueRecord }) {
  const tiles: { label: string; value: string; hint?: string }[] = [];
  if (isFiniteNumber(record.score?.value)) {
    const tier = humanize(record.score?.tier);
    tiles.push({ label: "case score", value: `${Math.round(record.score.value)}${tier ? ` · ${tier}` : ""}` });
  }
  if (isFiniteNumber(record.coverage) && isFiniteNumber(record.coverageTotal) && record.coverageTotal > 0) {
    tiles.push({
      label: "intake coverage",
      value: `${record.coverage}/${record.coverageTotal}`,
      hint: `${Math.round((record.coverage / record.coverageTotal) * 100)}% of checklist fields covered`,
    });
  }
  if (isFiniteNumber(record.transcriptSegments)) {
    tiles.push({ label: "transcript segments", value: String(record.transcriptSegments) });
  }
  if (isFiniteNumber(record.suggestions)) {
    tiles.push({ label: "suggestions served", value: String(record.suggestions) });
  }
  if (isFiniteNumber(record.feedback?.helpful) || isFiniteNumber(record.feedback?.unhelpful)) {
    tiles.push({
      label: "suggestion feedback",
      value: `${formatWholeNumber(record.feedback?.helpful)} helpful / ${formatWholeNumber(record.feedback?.unhelpful)} unhelpful`,
    });
  }
  if (isFiniteNumber(record.metrics?.triggerToCardMs?.p50)) {
    const p90 = record.metrics?.triggerToCardMs?.p90;
    tiles.push({
      label: "assist latency p50",
      value: formatSecondsFromMs(record.metrics.triggerToCardMs.p50),
      hint: isFiniteNumber(p90) ? `p90 ${formatSecondsFromMs(p90)}` : undefined,
    });
  }
  if (isFiniteNumber(record.metrics?.sttReconnects)) {
    tiles.push({ label: "speech reconnects", value: String(record.metrics.sttReconnects) });
  }
  if (cleanText(record.disposition)) {
    tiles.push({ label: "agent disposition", value: humanize(record.disposition) || "recorded" });
  }

  if (!tiles.length) return null;
  return (
    <DrillSection title="Record diagnostics" icon={ClipboardList}>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {tiles.map((tile) => (
          <StatTile key={tile.label} label={tile.label} value={tile.value} hint={tile.hint} />
        ))}
      </div>
    </DrillSection>
  );
}

function hasSummaryContent(record: QaQueueRecord): boolean {
  const summary = record.summary;
  if (!summary || typeof summary !== "object") return false;
  const hasFields =
    summary.fields && typeof summary.fields === "object"
      ? Object.values(summary.fields).some((value) => cleanText(value))
      : false;
  return Boolean(
    cleanText(summary.summary) ||
      arrayOf(summary.keyMoments).some((moment) => cleanText(moment)) ||
      arrayOf(summary.missingFields).some((field) => cleanText(field)) ||
      cleanText(summary.coaching) ||
      cleanText(summary.nextStep?.action) ||
      hasFields
  );
}

function hasDiagnosticsContent(record: QaQueueRecord): boolean {
  return Boolean(
    isFiniteNumber(record.score?.value) ||
      (isFiniteNumber(record.coverage) && isFiniteNumber(record.coverageTotal) && record.coverageTotal > 0) ||
      isFiniteNumber(record.transcriptSegments) ||
      isFiniteNumber(record.suggestions) ||
      isFiniteNumber(record.feedback?.helpful) ||
      isFiniteNumber(record.feedback?.unhelpful) ||
      isFiniteNumber(record.metrics?.triggerToCardMs?.p50) ||
      isFiniteNumber(record.metrics?.sttReconnects) ||
      cleanText(record.disposition)
  );
}

/** Expanded supervisor drill-down. Every block independently disappears when its data is absent. */
export function QaDrilldown({ record }: { record: QaQueueRecord }) {
  const dimensions = orderedDimensions(record.qa?.dimensions);
  const hasAnyAnalytics = Boolean(
    arrayOf(record.qa?.gates).length ||
      dimensions.length ||
      record.conversion ||
      record.convMetrics ||
      hasSummaryContent(record) ||
      arrayOf(record.transcript).some((entry) => cleanText(entry.text)) ||
      record.followups ||
      arrayOf(record.flags).some((flag) => cleanText(flag.label)) ||
      hasDiagnosticsContent(record)
  );

  if (!hasAnyAnalytics) {
    return (
      <div className="border-t border-zinc-100 bg-zinc-50/60 px-4 py-4">
        <p className="rounded-lg border border-dashed border-zinc-300 bg-white px-3 py-3 text-[11.5px] text-zinc-500">
          No additional call analytics were stored for this record.
        </p>
      </div>
    );
  }

  const showConversion = Boolean(record.conversion);
  const showConversationMetrics = Boolean(record.convMetrics);
  const showFollowups = Boolean(record.followups);
  const showFlags = arrayOf(record.flags).some((flag) => cleanText(flag.label));

  return (
    <div className="space-y-3 border-t border-zinc-100 bg-zinc-50/60 px-4 py-4">
      <FailedGates qa={record.qa} />
      <Dimensions qa={record.qa} />

      {(showConversion || showConversationMetrics) && (
        <div className={cn("grid items-start gap-3", showConversion && showConversationMetrics && "lg:grid-cols-2")}>
          <ConversionSignals conversion={record.conversion} />
          <ConversationMetrics metrics={record.convMetrics} />
        </div>
      )}

      <SummarySection record={record} />
      <TranscriptSection transcript={record.transcript} />

      {(showFollowups || showFlags) && (
        <div className={cn("grid items-start gap-3", showFollowups && showFlags && "lg:grid-cols-2")}>
          <FollowupSection followups={record.followups} />
          <FlagsSection flags={record.flags} />
        </div>
      )}

      <RecordDiagnostics record={record} />
    </div>
  );
}
