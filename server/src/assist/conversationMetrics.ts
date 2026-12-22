/**
 * Conversation-quality metrics derived purely from the finalized transcript —
 * no audio, no LLM, no wall clock. Everything is computed from the per-entry
 * final-arrival timestamps (`at`) and the optional measured speech durations
 * the pipeline is adding (`duration`). Pure and deterministic: same input,
 * same numbers, no Date.now(), no I/O.
 *
 * ---------------------------------------------------------------------------
 * TIMING MODEL (read this before trusting any number)
 * ---------------------------------------------------------------------------
 * `at` is the wall-clock ms when Deepgram's FINAL for that segment arrived.
 * A final is emitted after the speaker finishes a segment (this system runs
 * endpointing=300ms, plus network/recognition latency), so physically:
 *
 *      at  ≈  speech_end(segment) + endpointing_delay
 *
 * i.e. `at` is closest to the END of the speech, not the start. Two important
 * consequences:
 *
 *   1. A turn's speech interval is best modeled as [at - D, at] where D is the
 *      turn's estimated/measured speech duration.
 *   2. Nothing here is exact. Endpointing delay varies with pause structure,
 *      so all ms-level numbers are approximations. The metrics are designed
 *      to be conservative and comparable across calls — never treat a single
 *      value as ground truth.
 *
 * SPEECH-DURATION ESTIMATOR (two flavors — which one is used is documented
 * per metric):
 *
 *   rawSpeechMs   — `duration` when present, finite and > 0 (measured truth,
 *                   milliseconds per the transcript-entry contract), otherwise
 *                   text.length * MS_PER_CHAR where MS_PER_CHAR = 1000/15
 *                   (≈15 chars/sec ≈ 150 wpm conversational English/Spanish,
 *                   counting spaces). UNCAPPED — the best available guess of
 *                   how long the utterance itself takes to say.
 *
 *   cappedSpeechMs — min(rawSpeechMs, gap to the next timed turn on EITHER
 *                   channel). Used ONLY for talk-share, as specified: when
 *                   turns come rapid-fire the raw chars estimate would
 *                   over-attribute speaking time, so each turn's estimate is
 *                   bounded by the observed final-to-final gap. The final
 *                   timed turn has no successor and stays uncapped.
 *
 * Entries without a finite `at` are invisible to all timeline math (talk
 * share, latency, interrupts, monologues, dead air). They still count as
 * turns, and their text still feeds the agent words-per-minute mass (the WPM
 * estimator is text-derived and needs no timestamps). Entries without usable
 * text contribute nothing anywhere except turn counts.
 *
 * Every division is guarded; degenerate input (empty, single entry, single
 * speaker, all-untimed) returns zeros — never throws, never NaN.
 */

export interface ConversationMetrics {
  /** Count of caller transcript entries (finals). Untimed entries included. */
  callerTurns: number;
  /** Count of agent transcript entries (finals). Untimed entries included. */
  agentTurns: number;
  /**
   * Caller share of total estimated speaking time, 0..1. Capped estimator
   * (see header), timed entries only. 0 when nothing measurable was said.
   * Healthy PI intake discovery typically lands ~0.5–0.7 (the caller should
   * be talking more than the agent) — but this function only measures;
   * interpretation belongs to the caller.
   */
  callerTalkShare: number;
  /**
   * Mean latency (ms) from a caller question/emotional-disclosure final to
   * the first agent final within 15s. 0 when there are no paired moments.
   */
  avgResponseLatencyMs: number;
  /** Max of the same latency sample set; 0 when empty. */
  maxResponseLatencyMs: number;
  /**
   * Caller question/emotional moments with no agent final within 15s.
   * Caveat: a question asked in the last 15s of the transcript counts as
   * unanswered even if the agent was mid-reply when the call ended — the
   * transcript simply runs out. Treat end-of-call unanswered moments with
   * skepticism.
   */
  unansweredMoments: number;
  /**
   * Conservative interruption-ish count. An agent turn counts when ALL of:
   *   1. the immediately preceding timed transcript entry is a CALLER turn
   *      (an agent turn continuing the agent's own floor is never counted),
   *   2. the agent final arrived within [0, 400ms] after that caller final
   *      (near-simultaneous finals on the two channels), and
   *   3. the caller turn's raw estimated speech window — projected forward
   *      from its final — still covers the agent final's arrival, i.e. the
   *      caller utterance was substantive enough that they were plausibly
   *      mid-flow rather than finished. This excludes quick backchannels:
   *      a caller "yeah" (~250ms of speech) followed 350ms later by the
   *      agent does NOT count.
   * Caveats (why this undercounts, deliberately): `at` is speech-END plus
   * endpointing, so genuine overlaps where the agent barges in mid-caller-
   * sentence often surface as gaps well above 400ms once both sides' finals
   * land; this detector only catches the tightest cases. It also cannot
   * distinguish a true interruption from a fast acknowledgment ("mm-hm",
   * "right") — precision over recall, per the design stance of fastFlags.ts.
   */
  agentInterrupts: number;
  /**
   * Longest span (ms) covered by consecutive same-speaker timed turns, for
   * the agent. Span of a run = (lastAt - firstAt) + rawSpeechMs(first turn):
   * `at` approximates speech END, so the run's floor-holding started roughly
   * one first-turn-duration before the first final arrived. Caveats: untimed
   * entries are invisible — in mixed data this can merge two runs across an
   * untimed speaker change (acceptable because production transcripts are
   * normally fully timed); and a same-speaker run that straddles a dead-air
   * stretch includes that silence in its span — the spec's literal definition
   * is consecutive same-speaker turns, and in the common alternating
   * conversation the effect is nil.
   */
  agentLongestMonologueMs: number;
  /** Same, for the caller. */
  callerLongestMonologueMs: number;
  /**
   * Count of consecutive-timed-entry gaps strictly greater than 20s — i.e.
   * stretches with no transcript activity on either channel. Measured
   * final-to-final, matching the live pipeline's dead-air watchdog semantics
   * (time since last transcript activity); true acoustic silence is shorter
   * by up to one utterance duration, which is noise against a 20s threshold.
   * When callDurationMs is provided, the trailing stretch from the last
   * timed entry to the estimated call end is also evaluated (call start is
   * anchored at the first timed transcript entry — approximate, documented).
   */
  deadAirCount: number;
  /** Longest single dead-air gap (ms); 0 when none qualified. */
  deadAirMaxMs: number;
  /**
   * Agent speaking pace: total agent words (whitespace-split) over total
   * agent raw estimated speech minutes. Uses ALL agent entries, timed or
   * not — the estimator is text-derived either way, so untimed entries
   * contribute both their words and their estimated time, keeping numerator
   * and denominator paired. 0 when no agent speech is measurable. Very short
   * backchannels inflate momentary pace; meaningful only in aggregate.
   */
  agentWordsPerMinute: number;
}

/** Conversational speech ≈ 150 wpm ≈ 15 chars/sec including spaces. */
const MS_PER_CHAR = 1000 / 15;
/** Caller finish → agent response pairing window, inclusive. */
const RESPONSE_WINDOW_MS = 15_000;
/**
 * Near-simultaneity window for interruption-ish detection. Well below one
 * endpointing delay — only the clearest overlap cases can land inside it.
 */
const INTERRUPT_WINDOW_MS = 400;
/** Dead-air threshold: strictly-greater comparison against this gap. */
const DEAD_AIR_GAP_MS = 20_000;

/**
 * "Needs a response" heuristic — deliberately dead-simple and HIGH RECALL.
 * A caller turn counts as a question/emotional moment when ANY of:
 *   1. it contains a question mark (¿ or ?) — Deepgram smart-format punctuates
 *      obvious questions, but transcription punctuation is unreliable, so:
 *   2. it opens with an English question word/auxiliary (who/what/when/...),
 *      or contains a common English inversion frame anywhere ("can i",
 *      "how much", "do you", ...) — catches mid-utterance questions like
 *      "so I was wondering, can I still file";
 *   3. it contains a Spanish interrogative (qué/quién/cuándo/dónde/cómo/
 *      cuánto/por qué), accented or not. Unaccented "como"/"cuando" are also
 *      statement conjunctions — overmatching is accepted: this probe exists
 *      to measure responsiveness on MORE caller moments, not fewer, and the
 *      cost of a false positive is only an extra latency sample;
 *   4. it mentions injury/pain/distress, EN or ES — emotional disclosures
 *      demand acknowledgment even when phrased as statements ("my back is
 *      killing me", "me duele mucho"). Spanish stems match as loose
 *      substrings because \b is ASCII-centric around accented characters.
 */
const QUESTION_MARK_RE = /[?¿]/;

const EN_QUESTION_RE =
  /^\s*(who|what|when|where|why|how|which|can|could|will|would|is|are|am|do|does|did|should|may)\b|\b(how much|how long|how many|what if|can i|could i|do i|did i|will i|would i|should i|is it|are you|do you|does he|does she)\b/i;

// Spanish interrogatives need Unicode-aware boundaries: JS \b is ASCII-centric,
// so an accented final character ("qué", "cómo") never forms a word boundary
// against the following space and a naive \b pattern silently never matches.
// Instead: preceded by start-or-non-letter, followed by a non-letter lookahead.
// Deliberately includes unaccented variants (transcripts often drop accents) —
// "como"/"cuando" are also statement conjunctions; the overmatch is accepted
// because this probe exists to measure responsiveness on MORE caller moments.
const ES_QUESTION_RE =
  /(?:^|[^\p{L}\p{M}])(qu[eé]|qui[eé]n(?:es)?|cu[aá]ndo|d[oó]nde|c[oó]mo|cu[aá]nt[oa]s?|por qu[eé]|para qu[eé])(?![\p{L}\p{M}])/iu;

const PAIN_RE =
  /\b(pain|hurt|hurts|hurting|injured|injury|injuries|ache|aches|aching|sore|bleeding|broken|fracture|fractured|whiplash|concussion|swollen|stiff|crying|scared|afraid|devastated|overwhelmed|terrified|killing me)\b|dolor|duele|duelen|herid[ao]|heridas|lesi[oó]n|lesiones|lesionad[oa]s?|lastimad[oa]s?|sangrando|sangre|fractura|hinchad[oa]s?|llorando|asustad[oa]s?|muriendo/i;

function needsResponse(text: string): boolean {
  if (!text) return false;
  return (
    QUESTION_MARK_RE.test(text) ||
    EN_QUESTION_RE.test(text) ||
    ES_QUESTION_RE.test(text) ||
    PAIN_RE.test(text)
  );
}

interface TimedEntry {
  speaker: "caller" | "agent";
  text: string;
  at: number;
  duration?: number;
  /** Original input index — stable-order tiebreak for equal timestamps. */
  idx: number;
}

function isFiniteNumber(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

/** Measured duration when usable; milliseconds per the entry contract. */
function measuredDuration(e: { duration?: number }): number | null {
  return isFiniteNumber(e.duration) && e.duration > 0 ? e.duration : null;
}

/**
 * Uncapped best guess of the utterance's own speaking time in ms —
 * measured duration when present, else chars × MS_PER_CHAR. Never negative,
 * never NaN; empty text estimates to 0.
 */
function rawSpeechMs(e: { text: string; duration?: number }): number {
  const measured = measuredDuration(e);
  if (measured !== null) return measured;
  const len = typeof e.text === "string" ? e.text.length : 0;
  return len * MS_PER_CHAR;
}

function wordCount(text: string): number {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function zeroMetrics(): ConversationMetrics {
  return {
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
  };
}

/**
 * Compute conversational-quality metrics for one call transcript.
 *
 * @param transcript  Final transcript entries in any order — the pipeline
 *                    appends in arrival order but the two channels interleave,
 *                    so a copy is sorted defensively by timestamp. The input
 *                    array is never mutated.
 * @param callDurationMs  Optional total call length in ms. Used only for the
 *                    trailing dead-air stretch; anchored at the first timed
 *                    transcript entry (see header caveat).
 */
export function computeConversationMetrics(
  transcript: { speaker: "caller" | "agent"; text: string; at?: number; duration?: number }[],
  callDurationMs?: number
): ConversationMetrics {
  const metrics = zeroMetrics();
  if (!Array.isArray(transcript) || transcript.length === 0) return metrics;

  // --- Turn counts: every entry counts, timed or not. ---
  for (const e of transcript) {
    if (!e) continue;
    if (e.speaker === "caller") metrics.callerTurns++;
    else if (e.speaker === "agent") metrics.agentTurns++;
  }

  // --- Timed entries: valid finite timestamps only, sorted defensively.
  // Untimed entries are invisible to every timeline metric below. ---
  const timed: TimedEntry[] = [];
  for (let idx = 0; idx < transcript.length; idx++) {
    const e = transcript[idx];
    if (!e) continue;
    if (!isFiniteNumber(e.at)) continue;
    if (e.speaker !== "caller" && e.speaker !== "agent") continue;
    timed.push({
      speaker: e.speaker,
      text: typeof e.text === "string" ? e.text : "",
      at: e.at,
      duration: e.duration,
      idx,
    });
  }
  timed.sort((a, b) => a.at - b.at || a.idx - b.idx);

  const n = timed.length;

  // --- Per-timed-entry speech estimates. ---
  // capped: bounded by the gap to the next timed turn on either channel
  // (talk-share estimator, per spec); the final timed turn stays uncapped.
  const capped = new Array<number>(n);
  const raw = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    raw[i] = rawSpeechMs(timed[i]);
    if (measuredDuration(timed[i]) !== null) {
      // Measured durations are ground truth — no cap.
      capped[i] = raw[i];
    } else if (i + 1 < n) {
      const gap = Math.max(0, timed[i + 1].at - timed[i].at);
      capped[i] = Math.min(raw[i], gap);
    } else {
      capped[i] = raw[i];
    }
  }

  // --- Talk share (timed entries only). ---
  let callerMs = 0;
  let agentMs = 0;
  for (let i = 0; i < n; i++) {
    if (timed[i].speaker === "caller") callerMs += capped[i];
    else agentMs += capped[i];
  }
  const totalMs = callerMs + agentMs;
  if (totalMs > 0) metrics.callerTalkShare = callerMs / totalMs;

  // --- Responsiveness: caller question/emotional moments -> next agent final.
  const latencySamples: number[] = [];
  for (let i = 0; i < n; i++) {
    const e = timed[i];
    if (e.speaker !== "caller" || !needsResponse(e.text)) continue;
    const t = e.at;
    let latency: number | null = null;
    for (let j = i + 1; j < n; j++) {
      const candidate = timed[j];
      if (candidate.at > t + RESPONSE_WINDOW_MS) break; // sorted — no later hit possible
      if (candidate.speaker !== "agent") continue;
      if (candidate.at <= t) continue; // strict "after" — simultaneous finals don't pair
      latency = candidate.at - t;
      break;
    }
    if (latency === null) metrics.unansweredMoments++;
    else {
      latencySamples.push(latency);
    }
  }
  if (latencySamples.length) {
    const sum = latencySamples.reduce((a, b) => a + b, 0);
    metrics.avgResponseLatencyMs = sum / latencySamples.length;
    metrics.maxResponseLatencyMs = Math.max(...latencySamples);
  }

  // --- Interruption-ish behavior (see the metric docblock for the rules). ---
  for (let i = 1; i < n; i++) {
    const agentTurn = timed[i];
    if (agentTurn.speaker !== "agent") continue;
    const prev = timed[i - 1];
    if (prev.speaker !== "caller") continue; // continuations of agent floor never count
    const gap = agentTurn.at - prev.at;
    if (gap < 0 || gap > INTERRUPT_WINDOW_MS) continue;
    // The caller's raw (uncapped) speech window projected forward from their
    // final. MUST be uncapped: the capped estimate is bounded by exactly this
    // gap, which would make the ongoing-speech test unsatisfiable.
    if (raw[i - 1] > 0 && agentTurn.at < prev.at + raw[i - 1]) {
      metrics.agentInterrupts++;
    }
  }

  // --- Monologues: consecutive same-speaker runs over timed entries. ---
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && timed[j + 1].speaker === timed[i].speaker) j++;
    // Span: finals bracket the run's tail; the floor-holding began roughly one
    // first-turn-duration before the first final arrived (at ≈ speech end).
    const span = timed[j].at - timed[i].at + raw[i];
    if (timed[i].speaker === "caller") {
      if (span > metrics.callerLongestMonologueMs) metrics.callerLongestMonologueMs = span;
    } else {
      if (span > metrics.agentLongestMonologueMs) metrics.agentLongestMonologueMs = span;
    }
    i = j + 1;
  }

  // --- Dead air: final-to-final gaps strictly over the threshold. ---
  for (let k = 1; k < n; k++) {
    const gap = timed[k].at - timed[k - 1].at;
    if (gap > DEAD_AIR_GAP_MS) {
      metrics.deadAirCount++;
      if (gap > metrics.deadAirMaxMs) metrics.deadAirMaxMs = gap;
    }
  }
  // Trailing dead air — only when the caller told us how long the call ran.
  // Anchor: first timed transcript entry ≈ call start (approximate).
  if (isFiniteNumber(callDurationMs) && callDurationMs > 0 && n > 0) {
    const callEnd = timed[0].at + callDurationMs;
    const trailing = callEnd - timed[n - 1].at;
    if (trailing > DEAD_AIR_GAP_MS) {
      metrics.deadAirCount++;
      if (trailing > metrics.deadAirMaxMs) metrics.deadAirMaxMs = trailing;
    }
  }

  // --- Agent pace: words over estimated speech minutes. Uses ALL agent
  // entries (timed or not) — the raw estimator is text-derived either way,
  // so numerator and denominator stay paired for untimed speech. ---
  let agentWords = 0;
  let agentSpeechMs = 0;
  for (const e of transcript) {
    if (!e || e.speaker !== "agent") continue;
    const text = typeof e.text === "string" ? e.text : "";
    agentWords += wordCount(text);
    agentSpeechMs += rawSpeechMs({ text, duration: e.duration });
  }
  if (agentSpeechMs > 0) {
    metrics.agentWordsPerMinute = agentWords / (agentSpeechMs / 60_000);
  }

  return metrics;
}
