import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Inbox, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { fetchQaQueue } from "./api";
import { formatTimeOfDay } from "./format";
import { QaQueueRow } from "./QaQueueRow";
import type { QaQueueRecord } from "./types";

const REFRESH_INTERVAL_MS = 30_000;

type OutcomeCounts = {
  total: number;
  fail: number;
  review: number;
  pass: number;
  unscored: number;
};

function countOutcomes(rows: QaQueueRecord[]): OutcomeCounts {
  const counts: OutcomeCounts = { total: rows.length, fail: 0, review: 0, pass: 0, unscored: 0 };
  for (const row of rows) {
    const outcome = row.qa?.outcome;
    if (outcome === "fail") counts.fail += 1;
    else if (outcome === "review") counts.review += 1;
    else if (outcome === "pass") counts.pass += 1;
    else counts.unscored += 1;
  }
  return counts;
}

function CountItem({ label, count, dotClass }: { label: string; count: number; dotClass: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600">
      <span className={cn("h-1.5 w-1.5 rounded-full", dotClass)} />
      <span className="font-semibold tabular-nums text-zinc-800">{count}</span>
      {label}
    </span>
  );
}

function OutcomeStrip({ counts }: { counts: OutcomeCounts }) {
  return (
    <section className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 shadow-sm" aria-label="Queue outcome counts">
      <span className="inline-flex items-baseline gap-1.5 text-[11px] text-zinc-500">
        <span className="text-[16px] font-bold tabular-nums leading-none text-zinc-900">{counts.total}</span>
        total in queue
      </span>
      <div className="hidden h-4 w-px bg-zinc-200 sm:block" />
      <CountItem label="fail" count={counts.fail} dotClass="bg-red-500" />
      <CountItem label="review" count={counts.review} dotClass="bg-amber-500" />
      <CountItem label="pass" count={counts.pass} dotClass="bg-emerald-500" />
      <CountItem label="unscored" count={counts.unscored} dotClass="bg-zinc-400" />
    </section>
  );
}

function ErrorBanner({ message, onRetry, busy }: { message: string; onRetry: () => void; busy: boolean }) {
  return (
    <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-red-800">
      <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-semibold">Could not load the QA queue</p>
        <p className="mt-0.5 text-[11px] leading-snug text-red-700">{message}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Retry
      </button>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-3" role="status" aria-live="polite" aria-label="Loading QA queue">
      <div className="h-12 animate-pulse rounded-lg border border-zinc-200 bg-white" />
      {Array.from({ length: 5 }).map((_, index) => (
        <div key={index} className="animate-pulse rounded-lg border border-zinc-200 bg-white px-4 py-3">
          <div className="flex items-start gap-3">
            <div className="h-5 w-16 rounded-full bg-zinc-200" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex gap-3">
                <div className="h-3 w-24 rounded bg-zinc-200" />
                <div className="h-3 w-32 rounded bg-zinc-200" />
                <div className="h-3 w-28 rounded bg-zinc-200" />
              </div>
              <div className="flex gap-1.5">
                <div className="h-4 w-20 rounded-full bg-zinc-100" />
                <div className="h-4 w-24 rounded-full bg-zinc-100" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-zinc-300 bg-white px-6 py-16 text-center">
      <Inbox className="h-8 w-8 text-zinc-300" />
      <p className="mt-3 text-[13px] font-medium text-zinc-700">No calls need review right now</p>
      <p className="mt-1 text-[11.5px] text-zinc-500">The queue refreshes automatically every 30 seconds.</p>
    </div>
  );
}

/**
 * Supervisor-facing QA console. Self-contained by design: the orchestrator only
 * mounts this component and passes the admin token.
 */
export function AdminView({ token }: { token: string }) {
  const [rows, setRows] = useState<QaQueueRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (initial = false) => {
      // Sequence responses rather than blocking overlapping requests: a slow
      // network must not suppress the 30-second poll or a manual retry, and a
      // stale response must never overwrite a newer one.
      const requestSeq = ++requestSeqRef.current;
      const isCurrent = () => mountedRef.current && requestSeq === requestSeqRef.current;
      if (initial) setLoading(true);
      else setRefreshing(true);

      try {
        const queue = await fetchQaQueue(token);
        if (!isCurrent()) return;
        setRows(queue);
        setError(null);
        setLastUpdatedAt(Date.now());
      } catch (caught) {
        if (!isCurrent()) return;
        setError(caught instanceof Error ? caught.message : "Unknown QA queue error");
      } finally {
        if (isCurrent()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [token]
  );

  useEffect(() => {
    setRows([]);
    setError(null);
    setLastUpdatedAt(null);
    void load(true);
  }, [load]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      void load(false);
    }, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [load]);

  const counts = useMemo(() => countOutcomes(rows), [rows]);
  const busy = loading || refreshing;
  const initialLoading = loading && rows.length === 0;
  const showOutcomeStrip = rows.length > 0 || (!loading && !error);

  return (
    <div className="scroll-slim h-full overflow-y-auto bg-zinc-50">
      <div className="view-in mx-auto max-w-5xl px-4 py-5 sm:px-6 lg:px-8">
        <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-zinc-900 shadow-sm">
              <ShieldCheck className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-[18px] font-semibold tracking-tight text-zinc-950">Supervisor QA console</h1>
              <p className="mt-0.5 text-[11.5px] text-zinc-500">
                Intake calls surfaced for compliance, conversion, and coaching review.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {lastUpdatedAt !== null && (
              <span className="text-[10.5px] tabular-nums text-zinc-400">
                Updated {formatTimeOfDay(lastUpdatedAt)}
              </span>
            )}
            <Button variant="outline" size="sm" onClick={() => void load(false)} disabled={busy}>
              <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </header>

        {error && <ErrorBanner message={error} onRetry={() => void load(rows.length === 0)} busy={busy} />}

        {initialLoading ? (
          <LoadingSkeleton />
        ) : (
          <>
            {showOutcomeStrip && <OutcomeStrip counts={counts} />}
            {rows.length === 0 ? (
              error ? null : (
                <EmptyState />
              )
            ) : (
              <section aria-label="Calls needing review">
                <div className="mb-2 flex items-center gap-2 px-1">
                  <h2 className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                    Review queue
                  </h2>
                  <span className="text-[10px] text-zinc-400">{rows.length}</span>
                  <div className="h-px flex-1 bg-zinc-200" />
                </div>
                <div className="space-y-2 pb-6">
                  {rows.map((record, index) => (
                    <QaQueueRow
                      key={record.sessionId ?? `${record.startedAt ?? "unknown"}-${record.callerNumber ?? "caller"}-${index}`}
                      record={record}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
