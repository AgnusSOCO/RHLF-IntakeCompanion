import type { QaQueueRecord } from "./types";

/** snake_case / kebab-case / camelCase machine ids -> lowercase words. */
export function humanize(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const words = String(value)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return words.toLowerCase();
}

export function sentenceCase(value: unknown): string {
  const text = humanize(value);
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

const QA_REASON_LABELS: Record<string, string> = {
  qa_gate_fail: "gate failed",
  missed_close: "missed close",
  qa_review: "needs review",
  qa_low_score: "low score",
  low_coverage: "low coverage",
  alert_flag: "alert flag",
  unhelpful_suggestions: "unhelpful suggestions",
  no_disposition: "no disposition",
  no_summary: "no summary",
};

export function qaReasonLabel(reason: unknown): string {
  const key = typeof reason === "string" ? reason : "";
  return QA_REASON_LABELS[key] || humanize(reason) || "unknown reason";
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function dateFromUnknown(ts: unknown): Date | null {
  if (!isFiniteNumber(ts)) return null;
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatTimeOfDay(ts: unknown): string {
  const date = dateFromUnknown(ts);
  if (!date) return "time unavailable";
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/** Queue rows normally show only clock time; older rows need the day for context. */
export function formatQueueStartTime(ts: unknown): string {
  const date = dateFromUnknown(ts);
  if (!date) return "time unavailable";
  const time = formatTimeOfDay(ts);
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  if (sameDay) return time;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${time}`;
}

export function formatTimeWithSeconds(ts: unknown): string {
  const date = dateFromUnknown(ts);
  if (!date) return "";
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

export function formatDateTime(ts: unknown): string {
  const d = dateFromUnknown(ts);
  if (!d) return "";
  return `${d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })} · ${d.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })}`;
}

/** Compact call duration: 42s, 4m 12s, then 1h 4m. */
export function formatDurationMs(ms: unknown): string {
  if (!isFiniteNumber(ms) || ms < 0) return "duration unavailable";
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function queueRecordDurationMs(record: QaQueueRecord): number | undefined {
  if (
    isFiniteNumber(record.startedAt) &&
    isFiniteNumber(record.endedAt) &&
    record.endedAt >= record.startedAt
  ) {
    return record.endedAt - record.startedAt;
  }
  if (isFiniteNumber(record.durationMs) && record.durationMs >= 0) return record.durationMs;
  return isFiniteNumber(record.qa?.durationMs) && record.qa.durationMs >= 0
    ? record.qa.durationMs
    : undefined;
}

/** Conversation metrics store talk share as a 0–1 ratio; tolerate legacy 0–100 values. */
export function formatSharePercent(value: unknown): string {
  if (!isFiniteNumber(value)) return "—";
  const percent = value <= 1 ? value * 100 : value;
  return `${Math.round(Math.max(0, Math.min(100, percent)))}%`;
}

export function formatSecondsFromMs(value: unknown): string {
  if (!isFiniteNumber(value)) return "—";
  return `${(value / 1000).toFixed(1)}s`;
}

export function formatWholeNumber(value: unknown): string {
  if (!isFiniteNumber(value)) return "—";
  return String(Math.round(value));
}

export function clampScore(value: unknown): number | undefined {
  if (!isFiniteNumber(value)) return undefined;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function formatWeight(weight: unknown): string {
  if (!isFiniteNumber(weight)) return "";
  const percent = weight <= 1 ? weight * 100 : weight;
  return `${Math.round(percent)}% weight`;
}
