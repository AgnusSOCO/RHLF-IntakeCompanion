import type { QaQueueRecord } from "./types";

async function errorMessage(res: Response): Promise<string> {
  let detail = "";
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error.trim()) detail = body.error;
  } catch {
    // Non-JSON error bodies are fine — the status is the useful part.
  }
  if (res.status === 401) return "Admin token was rejected (401)";
  return `QA queue request failed (${res.status})${detail ? `: ${detail}` : ""}`;
}

/** Token-gated supervisor QA queue. Fetch-only by design — no client dependency. */
export async function fetchQaQueue(token: string): Promise<QaQueueRecord[]> {
  const params = new URLSearchParams({ token });
  let res: Response;
  try {
    res = await fetch(`/api/admin/qa?${params.toString()}`, { cache: "no-store" });
  } catch {
    throw new Error("Network unavailable — could not reach the QA queue");
  }
  if (!res.ok) throw new Error(await errorMessage(res));
  const data = (await res.json()) as { queue?: unknown };
  if (!Array.isArray(data.queue)) return [];
  return data.queue.filter(
    (row): row is QaQueueRecord => typeof row === "object" && row !== null
  );
}
