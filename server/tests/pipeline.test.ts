/**
 * Pipeline integration tests: verify the wiring between transcript events
 * and emitted guidance — fast flags, playbook detection, dead-air nudges,
 * pause behavior — without real sockets or LLM calls.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

process.env.LLM_API_KEY = ""; // deterministic: no LLM path in these tests

// --- Mock the Deepgram stream layer: capture callbacks, no sockets. ---
vi.mock("../src/audio/stt", () => {
  const callbacks = new Map<string, (r: unknown) => void>();
  class MockStream {
    reconnects = 0;
    constructor(
      speaker: string,
      onResult: (r: unknown) => void,
      _onError: (e: Error) => void
    ) {
      callbacks.set(speaker, onResult);
    }
    open() {}
    send() {}
    close() {}
    get connected() {
      return true;
    }
  }
  return {
    DeepgramLiveStream: MockStream,
    __callbacks: callbacks,
  };
});

// --- Mock the LLM layer: no network. ---
vi.mock("../src/assist/ai", async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>;
  return {
    ...orig,
    assistWithAi: vi.fn().mockResolvedValue(null),
    askAssistant: vi.fn().mockResolvedValue(null),
    extractChecklist: vi.fn().mockResolvedValue(null),
    summarizeCall: vi.fn().mockResolvedValue(null),
  };
});

import { CallPipeline } from "../src/audio/pipeline";
import { ObjectionEngine, Suggestion } from "../src/assist/objections";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sttMock = (await import("../src/audio/stt")) as any;

function inject(speaker: "caller" | "agent", text: string, isFinal = true) {
  const cb = sttMock.__callbacks.get(speaker) as (r: unknown) => void;
  cb({
    speaker,
    text,
    isFinal,
    speechFinal: isFinal,
    start: 0,
    duration: 1,
    language: "en",
  });
}

function makePipeline(scriptEnabled = false) {
  const objections = new ObjectionEngine();
  objections.load();
  const pipeline = new CallPipeline("test-session", "101", objections);
  const events: { type: string; data: unknown }[] = [];
  for (const ev of ["transcript", "suggestion", "flags", "checklist", "score", "script", "paused"]) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pipeline.bus.on(ev, (data: any) => events.push({ type: ev, data }));
  }
  return {
    pipeline,
    events,
    suggestions: () => events.filter((e) => e.type === "suggestion").map((e) => e.data as Suggestion),
    flags: () => events.filter((e) => e.type === "flags").map((e) => e.data),
    dispose: () => pipeline.dispose(),
  };
}

describe("CallPipeline wiring", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
  });

  it("fires fast flags on caller finals within milliseconds", () => {
    const h = makePipeline();
    h.pipeline.bus.on("flags", () => {});
    inject("caller", "I already have an attorney handling my case");
    const flagEvents = h.flags();
    expect(flagEvents.length).toBeGreaterThan(0);
    const flags = flagEvents[flagEvents.length - 1] as { label: string }[];
    expect(flags.some((f) => /represented/i.test(f.label))).toBe(true);
    h.dispose();
  });

  it("does not fire fast flags for benign caller speech", () => {
    const h = makePipeline();
    inject("caller", "my name is Maria Garcia and I live in Henderson");
    expect(h.flags()).toHaveLength(0);
    h.dispose();
  });

  it("surfaces playbook objections on caller finals", () => {
    const h = makePipeline();
    inject("caller", "how much does it cost to hire you?");
    const s = h.suggestions();
    expect(s.some((x) => x.objectionId === "cost")).toBe(true);
    h.dispose();
  });

  it("does not scan agent speech for caller objections", () => {
    const h = makePipeline();
    inject("agent", "how much does it cost you ask? well let me explain");
    // agent saying the keywords must not trigger the caller objection flow
    expect(h.suggestions().filter((x) => x.objectionId === "cost")).toHaveLength(0);
    h.dispose();
  });

  it("suppresses detection while paused", () => {
    const h = makePipeline();
    h.pipeline.setPaused(true);
    inject("caller", "how much does it cost?");
    expect(h.suggestions()).toHaveLength(0);
    h.dispose();
  });

  it("emits dead-air nudge after silence", async () => {
    vi.useFakeTimers();
    try {
      const h = makePipeline();
      inject("caller", "hello?");
      // reset suggestions from the hello, then advance past dead-air threshold
      vi.advanceTimersByTime(8_000);
      expect(h.suggestions().some((s) => s.objectionId === "dead-air")).toBe(true);
      h.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("finalizes with transcript, coverage and metrics shape", async () => {
    const h = makePipeline();
    inject("caller", "I was in a car accident last week");
    inject("agent", "I'm sorry that happened — tell me what happened");
    const result = await h.pipeline.finalize();
    expect(result).not.toBeNull();
    expect(result!.transcript.length).toBe(2);
    expect(result!.transcript[0].at).toBeTypeOf("number");
    expect(result!.coverage.total).toBeGreaterThan(0);
    const m = h.pipeline.metrics();
    expect(m.sttReconnects).toBe(0);
    h.dispose();
  });
});
