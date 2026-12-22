import type { ConvMetricsView, FollowupTaskView } from "../lib/types";

/**
 * Admin QA rows are persisted JSONB. Everything is optional here on purpose:
 * the queue contains records written before the analytics rollout, and the
 * supervisor console should degrade rather than blank out when a field is absent.
 */
export interface AdminTranscriptEntry {
  speaker?: string;
  text?: string;
  language?: string;
  at?: number;
  duration?: number;
}

export interface AdminCallSummary {
  summary?: string;
  fields?: Record<string, string>;
  keyMoments?: string[];
  coaching?: string;
  commitments?: { who?: string; text?: string }[];
  nextStep?: { action?: string; owner?: string; when?: string };
  sentiment?: string;
  askMade?: boolean;
  urgent?: boolean;
  missingFields?: string[];
}

export interface AdminQaEvidence {
  at?: number;
  quote?: string;
}

export interface AdminQaFinding {
  positive?: boolean;
  text?: string;
  evidence?: AdminQaEvidence;
}

export interface AdminQaDimension {
  score?: number;
  weight?: number;
  findings?: AdminQaFinding[];
}

export interface AdminQaGate {
  gate?: string;
  passed?: boolean;
  detail?: string;
  evidence?: AdminQaEvidence;
}

export interface AdminQaResult {
  totalScore?: number;
  outcome?: "pass" | "fail" | "review";
  gates?: AdminQaGate[];
  dimensions?: Record<string, AdminQaDimension | undefined>;
  durationMs?: number;
}

export interface AdminConversionSignals {
  askEvents?: { type?: string; at?: number }[];
  closePrompts?: number;
  buyingSignals?: number;
  violations?: { rule?: string; detail?: string; at?: number }[];
  disclosureGiven?: boolean;
}

export interface LatencyStats {
  p50?: number;
  p90?: number;
  n?: number;
}

export interface AdminPipelineMetrics {
  llmMs?: LatencyStats;
  extractionMs?: LatencyStats;
  triggerToCardMs?: LatencyStats;
  sttReconnects?: number;
}

export interface AdminFollowupPlan {
  tasks?: Partial<FollowupTaskView>[];
  totalAttempts?: number;
  channels?: string[];
  stopConditions?: string[];
}

export type AdminConvMetrics = Partial<ConvMetricsView>;

export interface QaQueueRecord {
  sessionId?: string;
  extensionId?: string;
  agentName?: string;
  callerNumber?: string;
  startedAt?: number;
  endedAt?: number;
  /** Present on /api/calls rows; /api/admin/qa rows normally need it derived. */
  durationMs?: number;
  transcriptSegments?: number;
  suggestions?: number;
  feedback?: { helpful?: number; unhelpful?: number };
  summary?: AdminCallSummary;
  transcript?: AdminTranscriptEntry[];
  coverage?: number;
  coverageTotal?: number;
  flags?: { label?: string; severity?: string }[];
  disposition?: string;
  notes?: { at?: number; author?: string; text?: string }[];
  score?: { value?: number; tier?: string };
  conversion?: AdminConversionSignals;
  metrics?: AdminPipelineMetrics;
  qa?: AdminQaResult;
  convMetrics?: AdminConvMetrics;
  dispositionAuto?: string;
  followups?: AdminFollowupPlan | null;
  qaReasons?: string[];
}
