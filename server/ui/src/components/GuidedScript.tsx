import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  MessageSquareText,
  RotateCcw,
} from "lucide-react";
import { cn } from "../lib/utils";
import type { ScriptSection, ScriptState, ScriptStep } from "../lib/types";

interface FlattenedStep {
  step: ScriptStep;
  section: ScriptSection;
  indexInSection: number;
}

const FRAME_CLASS = "shrink-0 bg-white px-5 pb-7 pt-8 sm:px-8 sm:pt-10 lg:px-10";
const CONTENT_WIDTH = "max-w-[27rem]";
const DONE_ID_SEPARATOR = "\u001f";

function flattenScript(script: ScriptState): FlattenedStep[] {
  return script.sections.flatMap((section) =>
    section.steps.map((step, indexInSection) => ({
      step,
      section,
      indexInSection,
    }))
  );
}

function GuidedScriptPlaceholder() {
  return (
    <section aria-label="Guided intake script" className={cn(FRAME_CLASS, "flex min-h-[232px] flex-col")}>
      <div className="flex flex-1 items-center justify-center">
        <div className="flex items-center gap-2 text-[13px] text-zinc-400">
          <MessageSquareText className="h-4 w-4" aria-hidden="true" />
          <span>The guided script appears here when a call starts</span>
        </div>
      </div>
    </section>
  );
}

function SectionDashes({
  viewed,
  justDoneIds,
}: {
  viewed: FlattenedStep;
  justDoneIds: ReadonlySet<string>;
}) {
  const sectionSteps = viewed.section.steps;
  const covered = sectionSteps.filter((step) => step.done).length;

  return (
    <div className="flex items-center">
      <span className="sr-only">
        {`${covered} of ${sectionSteps.length} questions covered in ${viewed.section.title}`}
      </span>
      <div aria-hidden="true" className="flex items-center gap-[5px]">
        {sectionSteps.map((step, index) => {
          const isViewed = index === viewed.indexInSection;
          return (
            <span
              key={step.id}
              className={cn(
                "h-[3px] rounded-full transition-colors duration-300",
                isViewed ? "w-5" : "w-3",
                step.done ? "bg-gold-500" : isViewed ? "bg-ink-800" : "bg-zinc-200",
                justDoneIds.has(step.id) && "guided-script-dash-flash"
              )}
            />
          );
        })}
      </div>
    </div>
  );
}

/**
 * Center-stage guided script: the agent's verbatim next question, with
 * view-only browsing. Completion remains server-owned — manual navigation
 * never marks anything covered, while every newly completed step pulls the
 * view back to the live beat.
 */
export function GuidedScript({
  script,
  callActive,
  onMarkDone,
}: {
  script?: ScriptState;
  callActive: boolean;
  onMarkDone?: (stepId: string) => void;
}) {
  const [viewedStepId, setViewedStepId] = useState<string | null>(null);
  const [justDoneIds, setJustDoneIds] = useState<ReadonlySet<string>>(new Set<string>());
  const previousDoneRef = useRef<Set<string> | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const flatSteps = useMemo(() => (script ? flattenScript(script) : []), [script]);
  const totalSteps = flatSteps.length;
  const scriptLoaded = Boolean(script);

  const { serverIndex, liveIndex } = useMemo(() => {
    const server = flatSteps.findIndex(({ step }) => step.id === script?.currentStepId);
    // currentStepId is authoritative. A null/unknown id means there is no
    // incomplete beat to point at, so the terminal review position is the end.
    const live = server >= 0 ? server : flatSteps.length - 1;
    return { serverIndex: server, liveIndex: live };
  }, [flatSteps, script?.currentStepId]);

  const viewedIndex = useMemo(() => {
    if (!flatSteps.length) return -1;
    if (viewedStepId && callActive) {
      const pinnedIndex = flatSteps.findIndex(({ step }) => step.id === viewedStepId);
      if (pinnedIndex >= 0) return pinnedIndex;
    }
    return liveIndex;
  }, [callActive, flatSteps, liveIndex, viewedStepId]);

  const doneKey = useMemo(
    () =>
      flatSteps
        .filter(({ step }) => step.done)
        .map(({ step }) => step.id)
        .join(DONE_ID_SEPARATOR),
    [flatSteps]
  );

  // Diff completions rather than positions: extraction is the source of truth,
  // and any newly covered beat unconditionally re-syncs the agent's view.
  useEffect(() => {
    if (!scriptLoaded) {
      previousDoneRef.current = null;
      return;
    }

    const nowDone = new Set(doneKey ? doneKey.split(DONE_ID_SEPARATOR) : []);
    const previousDone = previousDoneRef.current;
    previousDoneRef.current = nowDone;
    if (!previousDone) return;

    const freshlyDone = [...nowDone].filter((id) => !previousDone.has(id));
    if (!freshlyDone.length) return;

    setJustDoneIds((current) => new Set([...current, ...freshlyDone]));
    setViewedStepId(null);

    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setJustDoneIds(new Set<string>());
      flashTimerRef.current = null;
    }, 750);
  }, [doneKey, scriptLoaded]);

  // Script ids repeat from call to call; never carry a manual pin across an
  // unload/reload of the script itself, or from live navigation into review.
  useEffect(() => {
    if (!callActive || !scriptLoaded) setViewedStepId(null);
  }, [callActive, scriptLoaded]);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    },
    []
  );

  if (script && script.sections.length === 0) return null;
  if (!script || (!callActive && script.total === 0) || viewedIndex < 0) {
    return <GuidedScriptPlaceholder />;
  }

  const viewed = flatSteps[viewedIndex];
  if (!viewed) return <GuidedScriptPlaceholder />;

  const allDone = totalSteps > 0 && flatSteps.every(({ step }) => step.done);
  const offLive = callActive && serverIndex >= 0 && viewedIndex !== serverIndex;
  const canGoBack = viewedIndex > 0;
  const canGoForward = viewedIndex >= 0 && viewedIndex < totalSteps - 1;

  const goTo = (index: number) => {
    const target = flatSteps[index];
    if (!target) return;
    // Landing back on the live beat clears the manual override entirely, so
    // subsequent server movement is followed rather than merely matching once.
    setViewedStepId(index === liveIndex ? null : target.step.id);
  };

  return (
    <section aria-label="Guided intake script" className={FRAME_CLASS}>
      <div className={CONTENT_WIDTH}>
        <div className="flex items-start gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div
              title={viewed.section.title}
              className="truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-gold-600"
            >
              {viewed.section.title}
            </div>
            {viewed.step.done && (
              <span className="inline-flex shrink-0 items-center text-gold-600">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only">Covered</span>
              </span>
            )}
          </div>
          <div className="shrink-0 pt-px text-[11px] tabular-nums text-zinc-400">
            {`Step ${viewedIndex + 1} of ${totalSteps}`}
          </div>
        </div>

        <h2
          aria-live="polite"
          className={cn(
            "mt-4 max-w-[24rem] font-display text-[26px] leading-snug tracking-[-0.01em] text-pretty transition-colors duration-300",
            viewed.step.done ? "text-zinc-400" : "text-zinc-900"
          )}
        >
          {viewed.step.text}
        </h2>
      </div>

      {callActive ? (
        <div className={cn("mt-8 flex flex-wrap items-center gap-x-2.5 gap-y-2", CONTENT_WIDTH)}>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => goTo(viewedIndex - 1)}
              disabled={!canGoBack}
              aria-label="Previous question"
              title="View previous question — completion is unchanged"
              className="grid h-8 w-8 place-items-center rounded-md border border-zinc-200 bg-white text-zinc-500 shadow-sm transition-colors hover:border-zinc-300 hover:text-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => goTo(viewedIndex + 1)}
              disabled={!canGoForward}
              title="View next question — completion is unchanged"
              className="inline-flex h-8 items-center gap-1 rounded-md bg-ink-900 px-3 text-[12px] font-medium text-white shadow-sm transition-colors hover:bg-ink-800 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400"
            >
              Next question
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!viewed.step.done) onMarkDone?.(viewed.step.id);
            }}
            disabled={viewed.step.done || !onMarkDone}
            title={
              viewed.step.done
                ? "This question is already covered"
                : "Mark this question covered if extraction missed it"
            }
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed",
              viewed.step.done
                ? "text-gold-700"
                : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:text-zinc-300"
            )}
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            {viewed.step.done ? "Covered" : "Mark covered"}
          </button>

          {offLive && (
            <button
              type="button"
              onClick={() => setViewedStepId(null)}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-gold-300 bg-gold-100 px-2.5 text-[11px] font-medium text-gold-700 transition-colors hover:bg-gold-200"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Return to current
            </button>
          )}

          <div className="ml-auto flex items-center pl-1">
            <SectionDashes viewed={viewed} justDoneIds={justDoneIds} />
          </div>
        </div>
      ) : (
        <div className={cn("mt-8 flex items-center justify-between gap-4", CONTENT_WIDTH)}>
          <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
            <CheckCircle2 className="h-3.5 w-3.5 text-gold-600" aria-hidden="true" />
            {allDone ? "Script complete" : "Script review"}
          </div>
          <SectionDashes viewed={viewed} justDoneIds={justDoneIds} />
        </div>
      )}

      <div className={cn("mt-7 h-px bg-zinc-200", CONTENT_WIDTH)} />
    </section>
  );
}
