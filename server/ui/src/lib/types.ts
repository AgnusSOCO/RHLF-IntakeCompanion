// Wire protocol shared with server/src/hub.ts — keep in sync.

export type Speaker = "caller" | "agent";
export type SuggestionKind = "objection" | "faq" | "question" | "ai" | "nudge" | "whisper" | "close" | "compliance";

export interface TranscriptEvent {
  type: "transcript";
  speaker: Speaker;
  text: string;
  isFinal: boolean;
  speechFinal?: boolean;
  start?: number;
  duration?: number;
  language?: string;
  confidence?: number;
}

export interface SuggestionEvent {
  type: "suggestion";
  kind: SuggestionKind;
  objectionId: string;
  title: string;
  language?: string;
  response?: string;
  followUp?: string;
  escalate?: boolean;
  matchedText?: string;
}

export interface CallStartEvent {
  type: "callStart";
  extensionId: string;
  telephonySessionId: string;
  agentPartyId?: string;
  callerNumber?: string;
  priorCalls?: {
    count: number;
    lastAt: number | null;
    lastSummary?: string;
    lastDisposition?: string;
  };
}

export interface CallFlag {
  label: string;
  severity: "alert" | "info";
}

export interface SolClock {
  deadline: string;
  daysLeft: number;
  status: "open" | "approaching" | "critical" | "expired";
}

export interface CaseScore {
  value: number;
  tier: "low" | "warm" | "hot";
  drivers: string[];
  sol?: SolClock;
}

export interface ScoreEvent extends CaseScore {
  type: "score";
}

export interface HistoryCall {
  sessionId: string;
  extensionId: string;
  callerNumber?: string;
  startedAt: number;
  endedAt?: number;
  durationMs: number;
  transcriptSegments: number;
  suggestions: number;
  feedback: { helpful: number; unhelpful: number };
  summary?: {
    summary: string;
    fields: Record<string, string>;
    keyMoments: string[];
    coaching?: string;
  };
  transcript?: { speaker: string; text: string }[];
  coverage?: number;
  coverageTotal?: number;
  flags?: CallFlag[];
  disposition?: string;
  notes?: { at: number; author: string; text: string }[];
  score?: { value: number; tier: string };
}

export interface ChecklistItem {
  id: string;
  label: string;
  covered: boolean;
  detail?: string;
}

export interface ScriptStep {
  id: string;
  label: string;
  text: string;
  done: boolean;
}

export interface ScriptSection {
  id: string;
  title: string;
  steps: ScriptStep[];
}

export interface ScriptState {
  sections: ScriptSection[];
  currentStepId: string | null;
  completed: number;
  total: number;
}

export interface SummaryEvent {
  type: "summary";
  sessionId: string;
  summary: string;
  fields: Record<string, string>;
  keyMoments: string[];
  coaching?: string;
  /** Intake fields never collected before the call ended. */
  missingFields?: string[];
}

/* ---- Post-call analytics (mirrors server-side module shapes) ------------ */

export interface QaEvidenceItem {
  at: number;
  quote?: string;
}
export interface QaFinding {
  positive: boolean;
  text: string;
  evidence?: QaEvidenceItem;
}
export interface QaDimensionView {
  score: number;
  weight: number;
  findings: QaFinding[];
}
export interface QaGateView {
  gate: string;
  passed: boolean;
  detail: string;
  evidence?: QaEvidenceItem;
}
export interface QaResultView {
  totalScore: number;
  outcome: "pass" | "fail" | "review";
  gates: QaGateView[];
  dimensions: Record<"compliance" | "discovery" | "empathy" | "conversion" | "process", QaDimensionView>;
  durationMs: number;
}
export interface DispositionView {
  disposition: string;
  confidence: "high" | "medium" | "low";
  reasons: string[];
  signals: string[];
}
export interface FollowupTaskView {
  attempt: number;
  offsetMinutes: number;
  channel: "call" | "sms" | "email";
  purpose: string;
  scriptHint: string;
}
export interface FollowupPlanView {
  tasks: FollowupTaskView[];
  totalAttempts: number;
  channels: ("call" | "sms" | "email")[];
  stopConditions: string[];
}
export interface ConvMetricsView {
  callerTurns: number;
  agentTurns: number;
  callerTalkShare: number;
  avgResponseLatencyMs: number;
  maxResponseLatencyMs: number;
  unansweredMoments: number;
  agentInterrupts: number;
  agentLongestMonologueMs: number;
  callerLongestMonologueMs: number;
  deadAirCount: number;
  deadAirMaxMs: number;
  agentWordsPerMinute: number;
}
export interface AnalyticsEvent {
  type: "analytics";
  sessionId: string;
  qa: QaResultView;
  convMetrics: ConvMetricsView;
  disposition: DispositionView;
  followups: FollowupPlanView | null;
}

export type ServerEvent =
  | { type: "hello"; extensionId: string; activeSession: string | null }
  | { type: "agentInfo"; name: string | null }
  | { type: "flags"; flags: CallFlag[] }
  | CallStartEvent
  | { type: "callEnd"; extensionId: string; telephonySessionId: string }
  | { type: "state"; capturing?: boolean; mode?: string; paused?: boolean }
  | TranscriptEvent
  | SuggestionEvent
  | { type: "checklist"; items: ChecklistItem[] }
  | { type: "fields"; fields: Record<string, string> }
  | ScoreEvent
  | { type: "script"; state: ScriptState }
  | SummaryEvent
  | AnalyticsEvent
  | { type: "assist-thinking" }
  | { type: "paused"; paused: boolean }
  | { type: "stt-error"; message: string };

export interface TranscriptSegment {
  id: number;
  speaker: Speaker;
  text: string;
  language?: string;
  ts: number;
}

export interface GuidanceItem {
  key: string;
  kind: SuggestionKind;
  title: string;
  response?: string;
  followUp?: string;
  escalate?: boolean;
  matchedText?: string;
  language?: string;
  objectionId: string;
  receivedAt: number;
  feedback?: "helpful" | "unhelpful";
}
