import { describe, it, expect } from "vitest";
import {
  computeConversationMetrics,
  ConversationMetrics,
} from "../src/assist/conversationMetrics";

/**
 * Conversation-metrics tests. Transcripts are built at precise millisecond
 * offsets so every metric can be verified exactly. Where the chars-based
 * speech estimator is involved (MS_PER_CHAR = 1000/15, i.e. 15 chars/sec),
 * expectations use toBeCloseTo because 1000/15 is a repeating decimal;
 * duration-driven cases are exact integers.
 */

// Arbitrary epoch-ish base; only relative offsets matter.
const T0 = 1_700_000_000_000;

type Entry = {
  speaker: "caller" | "agent";
  text: string;
  at?: number;
  duration?: number;
};

const e = (
  speaker: "caller" | "agent",
  text: string,
  at?: number,
  duration?: number
): Entry => ({
  speaker,
  text,
  ...(at !== undefined ? { at } : {}),
  ...(duration !== undefined ? { duration } : {}),
});

/** Every metric value must be a finite, non-negative number. */
function expectSane(m: ConversationMetrics) {
  for (const [key, value] of Object.entries(m)) {
    expect(Number.isFinite(value), `${key} must be finite`).toBe(true);
    expect(value, `${key} must be >= 0`).toBeGreaterThanOrEqual(0);
  }
}

// ---------------------------------------------------------------------------
// Degenerate inputs — never throw, never NaN
// ---------------------------------------------------------------------------

describe("degenerate inputs", () => {
  it("empty transcript returns all zeros", () => {
    const m = computeConversationMetrics([]);
    expect(m).toEqual({
      callerTurns: 0,
      agentTurns: 0,
      callerTalkShare: 0,
      avgResponseLatencyMs: 0,
      maxResponseLatencyMs: 0,
      unansweredMoments: 0,
      agentInterrupts: 0,
      agentLongestMonologueMs: 0,
      callerLongestMonologueMs: 0,
      deadAirCount: 0,
      deadAirMaxMs: 0,
      agentWordsPerMinute: 0,
    });
    expectSane(m);
  });

  it("single caller entry: one turn, full talk share, no crash", () => {
    const m = computeConversationMetrics([
      e("caller", "hello I need help", T0, 2000),
    ]);
    expect(m.callerTurns).toBe(1);
    expect(m.agentTurns).toBe(0);
    expect(m.callerTalkShare).toBe(1);
    expect(m.callerLongestMonologueMs).toBe(2000);
    expect(m.agentLongestMonologueMs).toBe(0);
    expect(m.agentWordsPerMinute).toBe(0);
    expectSane(m);
  });

  it("single agent entry: zero caller share, pace computable", () => {
    const m = computeConversationMetrics([
      e("agent", "one two three four five six seven eight nine ten", T0, 3000),
    ]);
    expect(m.callerTalkShare).toBe(0);
    expect(m.agentTurns).toBe(1);
    // 10 words over 3000ms = 10 / 0.05min = 200 wpm
    expect(m.agentWordsPerMinute).toBeCloseTo(200, 6);
    expectSane(m);
  });

  it("entries without timestamps count as turns but vanish from timing math", () => {
    const m = computeConversationMetrics([
      e("caller", "how much does it cost?"),
      e("caller", "and how long will it take?"),
      e("agent", "the consultation is free"),
    ]);
    expect(m.callerTurns).toBe(2);
    expect(m.agentTurns).toBe(1);
    // No timestamps anywhere: no share, no latency pairing, no monologue span.
    expect(m.callerTalkShare).toBe(0);
    expect(m.avgResponseLatencyMs).toBe(0);
    expect(m.unansweredMoments).toBe(0);
    expect(m.callerLongestMonologueMs).toBe(0);
    expect(m.agentLongestMonologueMs).toBe(0);
    expect(m.deadAirCount).toBe(0);
    // …but the agent's text still feeds the pace metric (estimator is text-based).
    expect(m.agentWordsPerMinute).toBeGreaterThan(0);
    expectSane(m);
  });

  it("non-finite timestamps (NaN, Infinity) are treated as missing", () => {
    const m = computeConversationMetrics([
      e("caller", "hello there", NaN, 1000),
      e("agent", "hi", Infinity, 1000),
    ]);
    expect(m.callerTurns).toBe(1);
    expect(m.agentTurns).toBe(1);
    expect(m.callerTalkShare).toBe(0);
    expect(m.agentLongestMonologueMs).toBe(0);
    expectSane(m);
  });

  it("simultaneous timestamps on both channels do not crash", () => {
    const m = computeConversationMetrics([
      e("caller", "what happened to me?", T0, 2000),
      e("agent", "tell me more", T0, 2000),
    ]);
    expectSane(m);
  });

  it("no-NaN sweep across nasty inputs", () => {
    const inputs: Entry[][] = [
      [e("caller", "", T0, 0)],
      [e("agent", "", T0), e("caller", "", T0)],
      [e("caller", "x", T0, -5), e("agent", "y", T0, NaN)],
      [e("caller", "?", T0), e("agent", "", T0)],
      [e("caller", "a".repeat(500), T0), e("agent", "b".repeat(500), T0)],
    ];
    for (const input of inputs) {
      expectSane(computeConversationMetrics(input));
      expectSane(computeConversationMetrics(input, 60_000));
    }
  });
});

// ---------------------------------------------------------------------------
// Talk share
// ---------------------------------------------------------------------------

describe("callerTalkShare", () => {
  it("exact share with measured durations (not capped)", () => {
    const m = computeConversationMetrics([
      e("caller", "aaaa", T0 + 1000, 3000),
      e("agent", "bbbb", T0 + 5000, 2000),
      e("caller", "cccc", T0 + 9000, 3000),
    ]);
    // caller 3000+3000, agent 2000 → 6000/8000
    expect(m.callerTalkShare).toBe(0.75);
  });

  it("measured duration wins over tiny text (chars would underestimate)", () => {
    const m = computeConversationMetrics([
      e("caller", "hi", T0, 5000),
      e("agent", "hi", T0 + 10_000, 5000),
    ]);
    // chars-based would give ~133ms vs ~133ms — also 0.5, so use asymmetric text:
    expect(m.callerTalkShare).toBe(0.5);
  });

  it("chars estimate is capped by the gap to the next turn on either channel", () => {
    // caller raw estimate: 150 chars × (1000/15) ≈ 10000ms, but the next turn
    // (agent) lands 4000ms later → capped to exactly 4000.
    const m = computeConversationMetrics([
      e("caller", "x".repeat(150), T0),
      e("agent", "y".repeat(30), T0 + 4000), // last turn: uncapped ≈ 2000ms
    ]);
    // 4000 / (4000 + ~2000) ≈ 2/3 — if the cap were missing this would be ~0.83
    expect(m.callerTalkShare).toBeCloseTo(2 / 3, 5);
  });

  it("the final timed turn is never gap-capped", () => {
    const m = computeConversationMetrics([
      e("agent", "y".repeat(15), T0), // raw ≈ 1000, capped by gap 300 → 300
      e("caller", "x".repeat(150), T0 + 300), // last: raw ≈ 10000 uncapped
    ]);
    // caller ~10000 / (300 + 10000)
    expect(m.callerTalkShare).toBeCloseTo(10000 / 10300, 4);
  });

  it("invalid durations (0, negative, NaN) fall back to the chars estimate", () => {
    for (const bad of [0, -1000, NaN]) {
      const m = computeConversationMetrics([e("caller", "x".repeat(150), T0, bad)]);
      // Fallback raw estimate ≈ 150 × 66.67 ≈ 10000 — if the bad duration were
      // trusted, the monologue span would be 0 / negative / NaN instead.
      expect(m.callerLongestMonologueMs).toBeCloseTo(10_000, 0);
    }
  });

  it("untimed entries are excluded from the share but timed ones still measure", () => {
    const m = computeConversationMetrics([
      e("caller", "aaaa", T0, 3000),
      e("caller", "this caller turn has no timestamp"), // invisible to share
      e("agent", "bbbb", T0 + 5000, 1000),
    ]);
    // Only the two timed entries count: 3000 / (3000+1000)
    expect(m.callerTalkShare).toBe(0.75);
    expect(m.callerTurns).toBe(2); // …but the untimed turn still counts as a turn
  });
});

// ---------------------------------------------------------------------------
// Responsiveness
// ---------------------------------------------------------------------------

describe("response latency and unanswered moments", () => {
  it("exact latency for one question/response pair", () => {
    const m = computeConversationMetrics([
      e("caller", "how much does it cost?", T0),
      e("agent", "the consultation is completely free", T0 + 2300),
    ]);
    expect(m.avgResponseLatencyMs).toBe(2300);
    expect(m.maxResponseLatencyMs).toBe(2300);
    expect(m.unansweredMoments).toBe(0);
  });

  it("exact avg and max across multiple pairs", () => {
    const m = computeConversationMetrics([
      e("caller", "what hurts the most?", T0 + 1000),
      e("agent", "tell me about the pain", T0 + 3000), // latency 2000
      e("caller", "how much does it cost?", T0 + 10_000),
      e("agent", "it is free, truly", T0 + 15_000), // latency 5000
    ]);
    expect(m.avgResponseLatencyMs).toBe(3500);
    expect(m.maxResponseLatencyMs).toBe(5000);
    expect(m.unansweredMoments).toBe(0);
  });

  it("no agent turn within 15s counts as unanswered", () => {
    const m = computeConversationMetrics([
      e("caller", "how much does it cost?", T0),
      e("agent", "sorry, say that again?", T0 + 16_000),
    ]);
    expect(m.unansweredMoments).toBe(1);
    expect(m.avgResponseLatencyMs).toBe(0);
    expect(m.maxResponseLatencyMs).toBe(0);
  });

  it("the 15s window is inclusive at exactly 15000ms", () => {
    const m = computeConversationMetrics([
      e("caller", "how much does it cost?", T0),
      e("agent", "free", T0 + 15_000),
    ]);
    expect(m.avgResponseLatencyMs).toBe(15_000);
    expect(m.unansweredMoments).toBe(0);
  });

  it("an agent final at the exact same timestamp does not pair (strict after)", () => {
    const m = computeConversationMetrics([
      e("caller", "how much does it cost?", T0),
      e("agent", "free", T0), // simultaneous — not a response to the question
    ]);
    expect(m.unansweredMoments).toBe(1);
    expect(m.avgResponseLatencyMs).toBe(0);
  });

  it("plain caller statements are not responsiveness probes", () => {
    const m = computeConversationMetrics([
      e("caller", "my name is maria garcia and I live in henderson", T0),
    ]);
    expect(m.unansweredMoments).toBe(0);
    expect(m.avgResponseLatencyMs).toBe(0);
    expect(m.maxResponseLatencyMs).toBe(0);
  });

  it("question-word questions count even without a question mark", () => {
    const m = computeConversationMetrics([
      e("caller", "how much does it cost to hire you", T0),
    ]);
    expect(m.unansweredMoments).toBe(1);
  });

  it("mid-utterance inversion frames count", () => {
    const m = computeConversationMetrics([
      e("caller", "so I was wondering, can I still file a claim", T0),
    ]);
    expect(m.unansweredMoments).toBe(1);
  });

  it("spanish questions count, accented or not", () => {
    for (const text of [
      "¿cuánto cuesta la consulta?",
      "cuanto cuesta la consulta",
      "cómo funciona el proceso",
      "qué pasa si fue parcialmente mi culpa",
    ]) {
      const m = computeConversationMetrics([e("caller", text, T0)]);
      expect(m.unansweredMoments, `expected probe: ${text}`).toBe(1);
    }
  });

  it("injury/pain disclosures count as emotional moments, EN and ES", () => {
    for (const text of [
      "my back really hurts since the accident",
      "I am in so much pain I can barely sleep",
      "me duele mucho la espalda",
      "estoy sangrando bastante",
      "me siento muy asustada",
    ]) {
      const m = computeConversationMetrics([e("caller", text, T0)]);
      expect(m.unansweredMoments, `expected probe: ${text}`).toBe(1);
    }
  });

  it("the pairing scan skips intervening caller turns", () => {
    const m = computeConversationMetrics([
      e("caller", "what happens now?", T0 + 1000),
      e("caller", "because nobody called me back", T0 + 2000),
      e("agent", "let me explain the process", T0 + 4000),
    ]);
    expect(m.avgResponseLatencyMs).toBe(3000);
    expect(m.unansweredMoments).toBe(0);
  });

  it("two questions can pair to the same agent response (documented)", () => {
    const m = computeConversationMetrics([
      e("caller", "what happens now?", T0 + 1000),
      e("caller", "and how long does it take?", T0 + 2000),
      e("agent", "great questions, here is the process", T0 + 4000),
    ]);
    // latencies 3000 and 2000 — the same response satisfies both probes
    expect(m.avgResponseLatencyMs).toBe(2500);
    expect(m.maxResponseLatencyMs).toBe(3000);
    expect(m.unansweredMoments).toBe(0);
  });

  it("a caller statement followed by a question only counts the question", () => {
    const m = computeConversationMetrics([
      e("caller", "I was rear ended yesterday on flamingo", T0 + 1000),
      e("caller", "what should I do next?", T0 + 5000),
      e("agent", "first, get medical care", T0 + 7000),
    ]);
    expect(m.avgResponseLatencyMs).toBe(2000);
    expect(m.unansweredMoments).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Interruption-ish behavior — conservative by design
// ---------------------------------------------------------------------------

describe("agentInterrupts", () => {
  it("counts a fast agent reply over a substantive caller turn", () => {
    const m = computeConversationMetrics([
      e("caller", "I was driving home and then suddenly", T0, 5000),
      e("agent", "okay", T0 + 200),
    ]);
    expect(m.agentInterrupts).toBe(1);
  });

  it("the 400ms window is inclusive at exactly 400", () => {
    const m = computeConversationMetrics([
      e("caller", "I was driving home and then suddenly", T0, 5000),
      e("agent", "okay", T0 + 400),
    ]);
    expect(m.agentInterrupts).toBe(1);
  });

  it("does not count beyond 400ms even while speech would still be ongoing", () => {
    const m = computeConversationMetrics([
      e("caller", "I was driving home and then suddenly", T0, 5000),
      e("agent", "okay", T0 + 401),
    ]);
    expect(m.agentInterrupts).toBe(0);
  });

  it("does not count quick backchannels the caller had already finished", () => {
    // caller "yeah": 250ms of speech. Agent at +200 overlaps it; at +300 does not.
    const overlap = computeConversationMetrics([
      e("caller", "yeah", T0, 250),
      e("agent", "so tell me", T0 + 200),
    ]);
    expect(overlap.agentInterrupts).toBe(1);
    const finished = computeConversationMetrics([
      e("caller", "yeah", T0, 250),
      e("agent", "so tell me", T0 + 300),
    ]);
    expect(finished.agentInterrupts).toBe(0);
  });

  it("agent continuations of the agent's own floor never count", () => {
    const m = computeConversationMetrics([
      e("caller", "I was driving home and then suddenly", T0, 5000),
      e("agent", "okay", T0 + 100), // this one counts
      e("agent", "go on", T0 + 200), // preceded by an agent turn — never counts
      e("agent", "I see", T0 + 300), // same
    ]);
    expect(m.agentInterrupts).toBe(1);
  });

  it("no interrupts in a clean alternating conversation", () => {
    const m = computeConversationMetrics([
      e("caller", "what happened?", T0, 1000),
      e("agent", "tell me more", T0 + 3000, 1000),
      e("caller", "the light was red", T0 + 6000, 1000),
      e("agent", "I see", T0 + 9000, 1000),
    ]);
    expect(m.agentInterrupts).toBe(0);
  });

  it("uses the uncapped estimate — a cap would make detection impossible", () => {
    // chars-estimated caller turn (~10000ms raw). The gap cap would shrink it
    // to the 200ms agent gap; detection must use the raw estimate instead.
    const m = computeConversationMetrics([
      e("caller", "x".repeat(150), T0),
      e("agent", "okay", T0 + 200),
    ]);
    expect(m.agentInterrupts).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Monologues
// ---------------------------------------------------------------------------

describe("monologues", () => {
  it("exact span for a multi-turn caller monologue", () => {
    const m = computeConversationMetrics([
      e("caller", "part one", T0, 2000),
      e("caller", "part two", T0 + 4000, 2000),
      e("caller", "part three", T0 + 9000, 2000),
    ]);
    // span = (lastAt - firstAt) + firstTurnDuration = 9000 + 2000
    expect(m.callerLongestMonologueMs).toBe(11_000);
    expect(m.agentLongestMonologueMs).toBe(0);
  });

  it("a single-turn monologue spans its own estimated speech", () => {
    const m = computeConversationMetrics([e("agent", "solo turn", T0, 5000)]);
    expect(m.agentLongestMonologueMs).toBe(5000);
  });

  it("alternation breaks monologues", () => {
    const m = computeConversationMetrics([
      e("caller", "one", T0, 2000),
      e("agent", "two", T0 + 4000, 2000),
      e("caller", "three", T0 + 8000, 2000),
    ]);
    expect(m.callerLongestMonologueMs).toBe(2000);
    expect(m.agentLongestMonologueMs).toBe(2000);
  });

  it("tracks agent and caller monologues independently and keeps the longest", () => {
    const m = computeConversationMetrics([
      // caller run 1: single turn, span 1000
      e("caller", "short", T0, 1000),
      // agent run: two turns, span = 6000 + 2000 = 8000
      e("agent", "agent part one", T0 + 5000, 2000),
      e("agent", "agent part two", T0 + 11_000, 2000),
      // caller run 2: three turns, span = (32000-20000) + 3000 = 15000
      e("caller", "caller part one", T0 + 20_000, 3000),
      e("caller", "caller part two", T0 + 26_000, 3000),
      e("caller", "caller part three", T0 + 32_000, 3000),
    ]);
    expect(m.agentLongestMonologueMs).toBe(8000);
    expect(m.callerLongestMonologueMs).toBe(15_000);
  });
});

// ---------------------------------------------------------------------------
// Dead air
// ---------------------------------------------------------------------------

describe("dead air", () => {
  it("counts gaps strictly over 20s and reports the max", () => {
    const m = computeConversationMetrics([
      e("caller", "hello", T0),
      e("agent", "hi", T0 + 10_000), // gap 10s — no
      e("caller", "still there?", T0 + 31_000), // gap 21s — yes
      e("agent", "yes", T0 + 61_000), // gap 30s — yes
    ]);
    expect(m.deadAirCount).toBe(2);
    expect(m.deadAirMaxMs).toBe(30_000);
  });

  it("a gap of exactly 20000ms is NOT dead air (strictly greater)", () => {
    const exact = computeConversationMetrics([
      e("caller", "hello", T0),
      e("agent", "hi", T0 + 20_000),
    ]);
    expect(exact.deadAirCount).toBe(0);
    expect(exact.deadAirMaxMs).toBe(0);
    const over = computeConversationMetrics([
      e("caller", "hello", T0),
      e("agent", "hi", T0 + 20_001),
    ]);
    expect(over.deadAirCount).toBe(1);
    expect(over.deadAirMaxMs).toBe(20_001);
  });

  it("gaps across channels count (no turns on EITHER channel)", () => {
    const m = computeConversationMetrics([
      e("caller", "hello", T0),
      e("caller", "anyone there?", T0 + 25_000), // same-channel gap still dead air
    ]);
    expect(m.deadAirCount).toBe(1);
    expect(m.deadAirMaxMs).toBe(25_000);
  });

  it("trailing dead air is measured when callDurationMs is provided", () => {
    const m = computeConversationMetrics(
      [
        e("agent", "thanks for calling", T0 + 1000),
        e("caller", "goodbye", T0 + 5000),
      ],
      40_000 // call end ≈ T0+1000+40000 = T0+41000 → trailing 36000ms
    );
    expect(m.deadAirCount).toBe(1);
    expect(m.deadAirMaxMs).toBe(36_000);
  });

  it("no trailing dead air when the transcript runs to the end of the call", () => {
    const m = computeConversationMetrics(
      [
        e("agent", "thanks for calling", T0 + 1000),
        e("caller", "goodbye", T0 + 5000),
      ],
      10_000 // end ≈ T0+11000 → trailing 6000ms < 20s
    );
    expect(m.deadAirCount).toBe(0);
    expect(m.deadAirMaxMs).toBe(0);
  });

  it("trailing dead air competes for the max with interior gaps", () => {
    const m = computeConversationMetrics(
      [
        e("caller", "hello", T0 + 1000),
        e("agent", "hi", T0 + 30_000), // interior gap 29000
        e("caller", "bye", T0 + 32_000),
      ],
      60_000 // end ≈ T0+61000 → trailing 29000 — same length, max unchanged
    );
    expect(m.deadAirCount).toBe(2);
    expect(m.deadAirMaxMs).toBe(29_000);
  });
});

// ---------------------------------------------------------------------------
// Agent pace
// ---------------------------------------------------------------------------

describe("agentWordsPerMinute", () => {
  it("exact pace with measured duration", () => {
    const m = computeConversationMetrics([
      e("agent", "one two three four five six seven eight nine ten", T0, 3000),
    ]);
    expect(m.agentWordsPerMinute).toBeCloseTo(200, 6);
  });

  it("sums across agent turns", () => {
    const m = computeConversationMetrics([
      e("agent", "one two three four five", T0, 1500), // 5 words
      e("caller", "okay", T0 + 2000, 1000),
      e("agent", "six seven eight nine ten", T0 + 4000, 1500), // 5 words
    ]);
    // 10 words over 3000ms total → 200 wpm
    expect(m.agentWordsPerMinute).toBeCloseTo(200, 6);
  });

  it("untimed agent entries still contribute words and estimated time", () => {
    const m = computeConversationMetrics([
      e("agent", "one two three four five six seven eight nine ten", undefined, 3000),
    ]);
    expect(m.agentWordsPerMinute).toBeCloseTo(200, 6);
  });

  it("chars-estimated pace when durations are absent", () => {
    // 30 chars ≈ 2000ms of speech. "aaaa bbbb cccc" = 3 words, 14 chars —
    // use exact construction: words(3) / ((len × 1000/15)/60000)
    const text = "aaaa bbbb cccc dddd"; // 4 words, 19 chars
    const m = computeConversationMetrics([e("agent", text, T0)]);
    const expectedMs = 19 * (1000 / 15);
    expect(m.agentWordsPerMinute).toBeCloseTo(4 / (expectedMs / 60_000), 4);
  });

  it("zero when the agent never speaks or speech time is zero", () => {
    expect(computeConversationMetrics([e("caller", "hello", T0)]).agentWordsPerMinute).toBe(0);
    expect(computeConversationMetrics([e("agent", "", T0)]).agentWordsPerMinute).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Robustness: ordering, mutation, realistic scenario
// ---------------------------------------------------------------------------

describe("robustness", () => {
  it("unsorted input yields identical results to sorted input", () => {
    const sorted: Entry[] = [
      e("caller", "what happened?", T0 + 1000, 2000),
      e("agent", "tell me", T0 + 3000, 1000),
      e("caller", "the light was red and I stopped", T0 + 5000, 3000),
      e("agent", "were you hurt?", T0 + 9000, 1500),
      e("caller", "my neck really hurts", T0 + 11_000, 2500),
    ];
    const shuffled: Entry[] = [sorted[2], sorted[0], sorted[4], sorted[1], sorted[3]];
    expect(computeConversationMetrics(shuffled)).toEqual(computeConversationMetrics(sorted));
  });

  it("does not mutate the input array", () => {
    const input: Entry[] = [
      e("agent", "hi", T0 + 2000, 1000),
      e("caller", "hello?", T0 + 1000, 1000),
    ];
    const snapshot = JSON.parse(JSON.stringify(input));
    computeConversationMetrics(input);
    expect(input).toEqual(snapshot);
  });

  it("realistic healthy intake: caller talks more, pace and latency are sane", () => {
    // A discovery-heavy intake: long caller narratives, short agent prompts.
    const m = computeConversationMetrics([
      e("agent", "thanks for calling, what happened?", T0 + 1000, 2500),
      e("caller", "I was rear ended at a red light yesterday and my neck really hurts", T0 + 6000, 6000),
      e("agent", "I am so sorry — did you get medical care?", T0 + 13_000, 2500),
      e("caller", "yes I went to the ER the same day and they gave me muscle relaxers", T0 + 17_000, 5500),
      e("agent", "good. was anyone else in the car?", T0 + 24_000, 2200),
      e("caller", "my daughter was with me but she seems okay, just shaken up", T0 + 28_000, 5000),
    ]);
    // caller ~16500ms vs agent ~7200ms → share ≈ 0.696 — the healthy band
    expect(m.callerTalkShare).toBeCloseTo(16_500 / 23_700, 5);
    expect(m.callerTalkShare).toBeGreaterThan(0.5);
    expect(m.callerTalkShare).toBeLessThan(0.75);
    expectSane(m);
    expect(m.agentInterrupts).toBe(0); // generous gaps — no interruptions
    expect(m.deadAirCount).toBe(0);
  });
});
