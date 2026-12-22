/**
 * Pipeline integration tests: verify the wiring between transcript events
 * and emitted guidance — fast flags, playbook detection, dead-air nudges,
 * pause behavior — without real sockets or LLM calls.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const aiMock = (await import("../src/assist/ai")) as any;

/** Extraction result with 7 of 13 checklist fields covered — a solid intake. */
const COVERED_INTAKE = {
  covered: {
    caller_identity: "Maria Garcia, 702-555-1234",
    incident_type: "rear-end car accident",
    incident_date: "yesterday afternoon",
    location: "Flamingo and Decatur",
    how_it_happened: "rear-ended at a red light",
    injuries: "neck and back pain",
    medical: "went to ER same day",
  },
  fields: { incident_type: "car accident" },
  nudges: [],
  flags: [],
};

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
  for (const ev of ["transcript", "suggestion", "flags", "checklist", "score", "script", "paused", "fields"]) {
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

describe("Conversion engine wiring", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
  });

  it("fires compliance cards when the agent gives legal conclusions", () => {
    const h = makePipeline();
    inject("agent", "Oh yes, you definitely have a case here");
    const s = h.suggestions();
    expect(s.some((x) => x.kind === "compliance")).toBe(true);
    h.dispose();
  });

  it("does not fire compliance for correct deflections", () => {
    const h = makePipeline();
    inject("agent", "the attorney will review whether you have a case");
    expect(h.suggestions().filter((x) => x.kind === "compliance")).toHaveLength(0);
    h.dispose();
  });

  it("never scans caller speech for agent compliance violations", () => {
    const h = makePipeline();
    inject("caller", "my friend says I definitely have a case");
    expect(h.suggestions().filter((x) => x.kind === "compliance")).toHaveLength(0);
    h.dispose();
  });

  it("detects the ask when the agent offers a consultation", async () => {
    const h = makePipeline();
    inject("agent", "I can schedule your free consultation with the attorney right now");
    const result = await h.pipeline.finalize();
    expect(result!.conversion.askEvents.length).toBeGreaterThan(0);
    expect(result!.conversion.askEvents[0].type).toBe("consult");
    h.dispose();
  });

  it("records violations and disclosure in the conversion record", async () => {
    const h = makePipeline();
    inject("agent", "this call is being recorded for quality");
    inject("agent", "we're going to win this case for you");
    const result = await h.pipeline.finalize();
    expect(result!.conversion.disclosureGiven).toBe(true);
    expect(result!.conversion.violations.length).toBeGreaterThan(0);
    expect(result!.conversion.violations[0].rule).toBe("outcome-promise");
    h.dispose();
  });

  it("tracks SMS consent from caller speech as a field", () => {
    const h = makePipeline();
    inject("caller", "yes you can text me at this number");
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    expect(fieldEvents.length).toBeGreaterThan(0);
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.consent_to_text).toBe("consent");
    h.dispose();
  });

  it("later opt-out overrides earlier consent (TCPA revocation)", () => {
    const h = makePipeline();
    inject("caller", "yes you can text me");
    inject("caller", "actually don't text me, call me instead");
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.consent_to_text).toBe("optout");
    h.dispose();
  });
});

describe("Close engine wiring", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
    vi.useFakeTimers();
    aiMock.extractChecklist.mockResolvedValue(COVERED_INTAKE);
  });
  afterEach(() => {
    vi.useRealTimers();
    aiMock.extractChecklist.mockResolvedValue(null);
  });

  const advance = async (ms: number) => {
    // step in chunks so interval timers interleave with promise resolution
    for (let t = 0; t < ms; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
  };

  it("extraction pass populates checklist, fields and score", async () => {
    const h = makePipeline();
    inject("caller", "I was rear-ended at a red light yesterday");
    inject("caller", "my neck and back really hurt");
    await advance(13_000);
    expect(h.events.some((e) => e.type === "checklist")).toBe(true);
    expect(h.events.some((e) => e.type === "score")).toBe(true);
    const checklist = h.events.filter((e) => e.type === "checklist").pop()!.data as { covered: boolean }[];
    expect(checklist.filter((i) => i.covered).length).toBe(7);
    h.dispose();
  });

  it("fires a close card when the caller signals readiness on a covered intake", async () => {
    const h = makePipeline();
    inject("caller", "I was rear-ended at a red light yesterday");
    inject("caller", "yes I want to sign up with you guys");
    await advance(200_000); // past the 3-minute rapport gate
    const closeCards = h.suggestions().filter((x) => x.kind === "close");
    expect(closeCards.length).toBeGreaterThan(0);
    expect(closeCards[0].escalate).toBe(false);
    h.dispose();
  });

  it("never closes before the 3-minute rapport gate", async () => {
    const h = makePipeline();
    inject("caller", "yes I want to sign up with you guys");
    await advance(100_000); // under 3 minutes even with coverage
    expect(h.suggestions().filter((x) => x.kind === "close")).toHaveLength(0);
    h.dispose();
  });

  it("never closes into an alert flag even with a buying signal", async () => {
    const h = makePipeline();
    inject("caller", "I'm bleeding heavily, the ambulance is here");
    inject("caller", "yes I want to sign up with you guys");
    await advance(200_000);
    expect(h.suggestions().filter((x) => x.kind === "close")).toHaveLength(0);
    h.dispose();
  });

  it("never closes once the agent has made the ask themselves", async () => {
    const h = makePipeline();
    inject("agent", "I can schedule your free consultation right now");
    inject("caller", "yes I want to sign up with you guys");
    await advance(200_000);
    expect(h.suggestions().filter((x) => x.kind === "close")).toHaveLength(0);
    h.dispose();
  });

  it("prompts the multi-passenger scan once for motor-vehicle intakes", async () => {
    const h = makePipeline();
    inject("caller", "I was in a car accident on the 15");
    await advance(150_000); // past the 2-minute mark
    const scanCards = h.suggestions().filter((x) => x.objectionId === "passenger-scan");
    expect(scanCards).toHaveLength(1);
    h.dispose();
  });

  it("skips the passenger scan when the agent already asked", async () => {
    const h = makePipeline();
    inject("caller", "I was in a car accident on the 15");
    inject("agent", "was anyone else in the vehicle with you?");
    await advance(150_000);
    expect(h.suggestions().filter((x) => x.objectionId === "passenger-scan")).toHaveLength(0);
    h.dispose();
  });
});

describe("Recording disclosure nudge", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("nudges when no disclosure is detected after 45s", async () => {
    const h = makePipeline();
    inject("caller", "hi, I was in a car accident");
    for (let t = 0; t < 50_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    const disc = h.suggestions().filter((x) => x.objectionId === "disclosure-missing");
    expect(disc).toHaveLength(1);
    expect(disc[0].kind).toBe("compliance");
    expect(disc[0].escalate).toBe(false);
    h.dispose();
  });

  it("does not nudge when the agent gave the disclosure", async () => {
    const h = makePipeline();
    inject("agent", "this call is being recorded for quality purposes");
    inject("caller", "hi, I was in a car accident");
    for (let t = 0; t < 50_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    expect(h.suggestions().filter((x) => x.objectionId === "disclosure-missing")).toHaveLength(0);
    h.dispose();
  });

  it("nudges at most once per call", async () => {
    const h = makePipeline();
    inject("caller", "hello");
    for (let t = 0; t < 120_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    expect(h.suggestions().filter((x) => x.objectionId === "disclosure-missing")).toHaveLength(1);
    h.dispose();
  });
});

describe("Consent authority", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
    vi.useFakeTimers();
    aiMock.extractChecklist.mockResolvedValue({
      covered: {},
      // The LLM pass sees the earlier consent moment and reports it — but the
      // caller's later deterministic opt-out must remain authoritative.
      fields: { consent_to_text: "consent" },
      nudges: [],
      flags: [],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    aiMock.extractChecklist.mockResolvedValue(null);
  });

  it("extraction cannot resurrect consent after a deterministic opt-out", async () => {
    const h = makePipeline();
    inject("caller", "yes you can text me");
    inject("caller", "actually don't text me anymore");
    for (let t = 0; t < 26_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.consent_to_text).toBe("optout");
    h.dispose();
  });

  it("extraction consent is accepted when no deterministic signal exists", async () => {
    aiMock.extractChecklist.mockResolvedValue({
      covered: {},
      fields: { consent_to_text: "consent", caller_name: "Maria" },
      nudges: [],
      flags: [],
    });
    const h = makePipeline();
    inject("caller", "my name is Maria");
    for (let t = 0; t < 26_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.consent_to_text).toBe("consent");
    expect(last.caller_name).toBe("Maria");
    h.dispose();
  });
});

describe("Post-call analytics wiring", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
    vi.useFakeTimers();
    aiMock.extractChecklist.mockResolvedValue(COVERED_INTAKE);
  });
  afterEach(() => {
    vi.useRealTimers();
    aiMock.extractChecklist.mockResolvedValue(null);
    aiMock.summarizeCall.mockResolvedValue(null);
  });

  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
  };

  it("finalize returns qa, convMetrics, disposition and followups", async () => {
    const h = makePipeline();
    inject("agent", "this call is being recorded for quality");
    inject("caller", "I was rear-ended at a red light yesterday, my neck hurts");
    inject("agent", "I'm so sorry that happened to you. Let me help.");
    await advance(200_000);
    const result = await h.pipeline.finalize();
    expect(result).not.toBeNull();
    expect(result!.analytics).toBeDefined();
    expect(result!.analytics.qa.totalScore).toBeGreaterThanOrEqual(0);
    expect(result!.analytics.qa.totalScore).toBeLessThanOrEqual(100);
    expect(["pass", "review", "fail"]).toContain(result!.analytics.qa.outcome);
    expect(result!.analytics.convMetrics.callerTurns).toBeGreaterThan(0);
    expect(result!.analytics.disposition.disposition).toBeTruthy();
    h.dispose();
  });

  it("a compliance violation produces a qa fail outcome", async () => {
    const h = makePipeline();
    inject("caller", "I was in a car accident");
    inject("agent", "we're going to win this case for you, guaranteed");
    await advance(30_000);
    const result = await h.pipeline.finalize();
    expect(result!.analytics.qa.outcome).toBe("fail");
    const gate = result!.analytics.qa.gates.find((g) => g.gate === "no-outcome-promise");
    expect(gate?.passed).toBe(false);
    h.dispose();
  });

  it("a clean call with no violations passes the hard gates", async () => {
    const h = makePipeline();
    inject("agent", "this call is being recorded for quality purposes");
    inject("caller", "I was rear-ended and my back really hurts");
    inject("agent", "I'm so sorry — that sounds really painful. Let me get some details.");
    inject("agent", "I can schedule your free consultation with the attorney right now");
    inject("caller", "yes that would be great, tomorrow at 2pm works");
    inject("agent", "perfect, you're all set for tomorrow at 2pm with the attorney");
    await advance(200_000);
    const result = await h.pipeline.finalize();
    const hardGates = result!.analytics.qa.gates.filter((g) =>
      ["no-outcome-promise", "no-fee-quote", "no-legal-advice", "no-case-value"].includes(g.gate)
    );
    expect(hardGates.every((g) => g.passed)).toBe(true);
    expect(result!.analytics.qa.outcome).not.toBe("fail");
    h.dispose();
  });

  it("a substantial intake with no commitment is classified needs-followup with a full cadence", async () => {
    aiMock.extractChecklist.mockResolvedValue({
      covered: COVERED_INTAKE.covered,
      fields: {
        incident_type: "car accident",
        caller_name: "Maria Garcia",
        injuries: "neck and back pain",
        location: "Flamingo and Decatur",
      },
      nudges: [],
      flags: [],
    });
    const h = makePipeline();
    inject("caller", "I was rear-ended at a red light, my neck and back hurt");
    inject("agent", "I'm so sorry. Can you tell me more about what happened?");
    inject("caller", "the other driver just slammed into me at the light");
    inject("agent", "did you get medical care?");
    inject("caller", "yes I went to the ER that same night");
    inject("caller", "they took x-rays and gave me muscle relaxers");
    inject("agent", "and do you know if the other driver had insurance?");
    inject("caller", "yes the police report says they were insured");
    await advance(240_000); // 4-minute intake, no ask, no commitment
    const result = await h.pipeline.finalize();
    expect(result!.analytics.disposition.disposition).toBe("needs-followup");
    expect(result!.analytics.followups).not.toBeNull();
    expect(result!.analytics.followups!.totalAttempts).toBeGreaterThanOrEqual(7);
    h.dispose();
  });

  it("a very short contentless call does not earn a follow-up cadence", async () => {
    const h = makePipeline();
    inject("caller", "hello?");
    inject("agent", "hello, this is Richard Harris law firm");
    inject("caller", "sorry wrong number");
    await advance(8_000);
    const result = await h.pipeline.finalize();
    expect(["spam-or-wrong-number", "dropped-unknown", "incomplete"]).toContain(
      result!.analytics.disposition.disposition
    );
    if (result!.analytics.disposition.disposition === "spam-or-wrong-number") {
      expect(result!.analytics.followups).toBeNull();
    }
    h.dispose();
  });

  it("convMetrics reflect the conversation that actually happened", async () => {
    const h = makePipeline();
    inject("caller", "my neck really hurts after the accident?");
    await vi.advanceTimersByTimeAsync(1_000);
    inject("agent", "I'm so sorry, tell me more about the pain");
    await advance(5_000);
    const result = await h.pipeline.finalize();
    const m = result!.analytics.convMetrics;
    expect(m.callerTurns).toBe(1);
    expect(m.agentTurns).toBe(1);
    expect(m.avgResponseLatencyMs).toBeGreaterThan(0);
    expect(m.avgResponseLatencyMs).toBeLessThan(15_000);
    h.dispose();
  });
});

describe("Agent field corrections", () => {
  beforeEach(() => {
    sttMock.__callbacks.clear();
    vi.useFakeTimers();
    aiMock.extractChecklist.mockResolvedValue({
      covered: {},
      fields: { caller_name: "Maria Garcia" }, // extraction keeps extracting the WRONG spelling
      nudges: [],
      flags: [],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    aiMock.extractChecklist.mockResolvedValue(null);
  });

  it("setField updates live fields and emits", () => {
    const h = makePipeline();
    h.pipeline.setField("caller_name", "Marya García");
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.caller_name).toBe("Marya García");
    h.dispose();
  });

  it("extraction never reverts an agent correction", async () => {
    const h = makePipeline();
    inject("caller", "my name is Maria");
    h.pipeline.setField("caller_name", "Marya García");
    for (let t = 0; t < 26_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.caller_name).toBe("Marya García");
    h.dispose();
  });

  it("extraction still fills fields the agent has NOT corrected", async () => {
    const h = makePipeline();
    inject("caller", "my name is Maria");
    h.pipeline.setField("location", "Flamingo and Decatur");
    for (let t = 0; t < 26_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000);
    const fieldEvents = h.events.filter((e) => e.type === "fields");
    const last = fieldEvents[fieldEvents.length - 1].data as Record<string, string>;
    expect(last.caller_name).toBe("Maria Garcia"); // extraction value lands
    expect(last.location).toBe("Flamingo and Decatur"); // correction preserved
    h.dispose();
  });
});
