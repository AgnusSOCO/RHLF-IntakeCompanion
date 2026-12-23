import { useEffect, useState } from "react";
import { History, Radio, ShieldAlert } from "lucide-react";
import { AdminView } from "./admin/AdminView";
import { AskBar } from "./components/AskBar";
import { CallerHeader } from "./components/CallerHeader";
import { DispositionBar } from "./components/DispositionBar";
import { EndCallButton } from "./components/EndCallButton";
import { FlagStrip } from "./components/FlagStrip";
import { GuidanceCard, ThinkingCard } from "./components/GuidanceCard";
import { GuidedScript } from "./components/GuidedScript";
import { HandoffButton } from "./components/HandoffButton";
import { HistoryView } from "./components/HistoryView";
import { Lightbulb } from "lucide-react";
import { PostCallReview } from "./components/PostCallReview";
import { RaiseHandButton } from "./components/RaiseHandButton";
import { SidebarAgent } from "./components/SidebarAgent";
import { SidebarLeadSheet } from "./components/SidebarLeadSheet";
import { SidebarScore } from "./components/SidebarScore";
import { SummaryCard } from "./components/SummaryCard";
import { TranscriptRail } from "./components/TranscriptRail";
import { useAssistant } from "./lib/useAssistant";
import { cn } from "./lib/utils";

type Tab = "live" | "history";

export default function App() {
  // Supervisor console: /ui/?admin=<ADMIN_TOKEN> renders the QA queue
  // instead of the agent workspace.
  const adminToken = new URLSearchParams(location.search).get("admin");
  if (adminToken) return <AdminView token={adminToken} />;
  return <AgentApp />;
}

function AgentApp() {
  const params = new URLSearchParams(location.search);
  const extensionId = params.get("extensionId");
  const token = params.get("token");
  const { state, setPaused, dismiss, sendFeedback, ask, markStepDone, cardStaleMs } = useAssistant(extensionId, token);
  const [tab, setTab] = useState<Tab>("live");
  const now = Date.now();

  // A live call always takes priority — snap back to the Live tab on callStart.
  useEffect(() => {
    if (state.call.active) setTab("live");
  }, [state.call.active]);

  // Keyboard-first card actions during a call: d=dismiss, c=copy,
  // 1/2 = thumbs up/down on the newest card. Skips while typing.
  useEffect(() => {
    if (!state.call.active) return;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
      const top = state.cards[0];
      if (!top) return;
      if (e.key === "d") dismiss(top.key);
      else if (e.key === "c") {
        navigator.clipboard?.writeText(top.response || top.title).catch(() => {});
      } else if (e.key === "1") sendFeedback(top, true);
      else if (e.key === "2") sendFeedback(top, false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.call.active, state.cards, dismiss, sendFeedback]);

  if (!extensionId || !token) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <ShieldAlert className="h-6 w-6 text-zinc-300" />
        <p className="text-sm font-medium text-zinc-700">Missing connection details</p>
        <p className="text-xs text-zinc-500">
          This page is opened by the Intake Companion app with an extension and token.
        </p>
      </div>
    );
  }

  const callerName = state.liveFields.caller_name || undefined;

  return (
    <div className="flex h-full overflow-hidden bg-white">
      {/* ---- Dark brand sidebar ------------------------------------------ */}
      <aside className="flex w-[264px] shrink-0 flex-col bg-ink-950">
        <div className="border-b border-white/10 px-5 pb-4 pt-5">
          <img src="brand/rhlf-logo.png" alt="Richard Harris Law Firm" className="w-full max-w-[200px]" />
        </div>

        <nav className="flex flex-col gap-0.5 px-3 pt-3">
          {(
            [
              { id: "live", label: "Live call", icon: Radio },
              { id: "history", label: "History", icon: History },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-3 py-2 text-[12.5px] font-medium transition-colors",
                tab === id
                  ? "bg-white/10 text-zinc-100"
                  : "text-zinc-500 hover:bg-white/5 hover:text-zinc-300"
              )}
            >
              <Icon className={cn("h-3.5 w-3.5", id === "live" && state.call.active && "text-gold-400")} />
              {label}
              {id === "live" && state.call.active && (
                <span className="ml-auto h-1.5 w-1.5 rounded-full bg-gold-400" />
              )}
            </button>
          ))}
        </nav>

        <div className="scroll-slim mt-4 min-h-0 flex-1 overflow-y-auto border-t border-white/10">
          <SidebarLeadSheet
            fields={state.liveFields}
            callActive={state.call.active}
            callerNumber={state.call.callerNumber}
            extensionId={extensionId}
            token={token}
          />
          <SidebarScore
            score={state.score}
            callActive={state.call.active}
            coverage={state.checklist.filter((c) => c.covered).length}
            coverageTotal={state.checklist.length}
          />
        </div>

        <div className="border-t border-white/10">
          <div className="flex items-center gap-1.5 px-5 pt-2.5 text-[10px] text-zinc-600">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                state.conn === "online" ? "bg-emerald-500" : state.conn === "connecting" ? "bg-amber-400" : "bg-red-500"
              )}
            />
            {state.conn === "online" ? "Connected" : state.conn === "connecting" ? "Connecting…" : "Disconnected"}
          </div>
          <SidebarAgent name={state.agentName} extensionId={extensionId} />
        </div>
      </aside>

      {/* ---- Center column ------------------------------------------------ */}
      <main className="flex min-w-0 flex-1 flex-col">
        {tab === "history" ? (
          <div className="view-in flex min-h-0 flex-1 flex-col" key="history">
            <HistoryView extensionId={extensionId} token={token} callActive={state.call.active} />
          </div>
        ) : (
          <div className="view-in flex min-h-0 flex-1 flex-col" key="live">
            <CallerHeader
              active={state.call.active}
              callerNumber={state.call.callerNumber}
              callerName={callerName}
              startedAt={state.call.startedAt}
              paused={state.paused}
              onPause={setPaused}
              speaking={state.speaking}
              actions={
                <div className="flex items-center gap-1.5">
                  <RaiseHandButton
                    callActive={state.call.active}
                    sessionId={state.call.sessionId}
                    extensionId={extensionId}
                    token={token}
                  />
                  <HandoffButton
                    callActive={state.call.active}
                    callerNumber={state.call.callerNumber}
                    fields={state.liveFields}
                    checklist={state.checklist}
                    flags={state.flags}
                    segments={state.segments}
                  />
                  <EndCallButton
                    callActive={state.call.active}
                    sessionId={state.call.sessionId}
                    extensionId={extensionId}
                    token={token}
                  />
                </div>
              }
            />
            {state.error && (
              <div className="border-b border-amber-200 bg-amber-50 px-5 py-1.5 text-[11px] text-amber-700">
                Transcription: {state.error}
              </div>
            )}

            <GuidedScript script={state.script} callActive={state.call.active} onMarkDone={markStepDone} />

            {/* Guidance feed */}
            <div className="scroll-slim min-h-0 flex-1 overflow-y-auto px-6 pb-3 pt-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                  Intake guidance
                </span>
                <div className="h-px flex-1 bg-zinc-200" />
              </div>
              <FlagStrip flags={state.flags} />
              {state.thinking && <ThinkingCard />}
              {state.summary && <SummaryCard summary={state.summary} />}
              {state.summary && !state.call.active && (
                <div className="mt-2">
                  <DispositionBar
                    sessionId={state.summary.sessionId}
                    extensionId={extensionId}
                    token={token}
                    suggested={
                      state.analytics?.sessionId === state.summary.sessionId
                        ? state.analytics.disposition.disposition
                        : undefined
                    }
                  />
                </div>
              )}
              {state.analytics &&
                state.summary &&
                state.analytics.sessionId === state.summary.sessionId &&
                !state.call.active && (
                  <div className="mt-2">
                    <PostCallReview
                      analytics={state.analytics}
                      extensionId={extensionId}
                      token={token}
                    />
                  </div>
                )}
              <div className="mt-2 flex flex-col gap-2">
                {state.cards.map((c, i) => (
                  <GuidanceCard
                    key={c.key}
                    card={c}
                    featured={i === 0}
                    stale={now - c.receivedAt > cardStaleMs}
                    onDismiss={() => dismiss(c.key)}
                    onFeedback={(h) => sendFeedback(c, h)}
                  />
                ))}
              </div>
              {!state.thinking && state.cards.length === 0 && !state.summary && (
                <div className="mt-2 flex items-center gap-2.5 rounded-lg border border-dashed border-zinc-300 bg-white px-3.5 py-3 text-xs text-zinc-500">
                  <Lightbulb className="h-4 w-4 shrink-0 text-zinc-300" />
                  {state.call.active
                    ? "Listening — suggested responses will appear here when you need them."
                    : "Approved responses and AI suggestions will appear here during a call."}
                </div>
              )}
            </div>

            <AskBar
              callActive={state.call.active}
              thinking={state.thinking}
              onAsk={ask}
            />
            <footer className="flex items-center justify-center gap-1.5 border-t border-zinc-200 bg-white px-4 py-1.5 text-[10px] text-zinc-500">
              <ShieldAlert className="h-3 w-3" />
              For intake only. Do not provide legal advice.
            </footer>
          </div>
        )}
      </main>

      {/* ---- Right transcript rail ---------------------------------------- */}
      {tab === "live" && (
        <aside className="hidden w-[330px] shrink-0 flex-col border-l border-zinc-200 bg-zinc-50/60 lg:flex">
          <TranscriptRail
            segments={state.segments}
            interim={state.interim}
            callActive={state.call.active}
            callerName={callerName}
          />
        </aside>
      )}
    </div>
  );
}
