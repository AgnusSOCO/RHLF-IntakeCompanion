import { EventEmitter } from "node:events";
import { DeepgramLiveStream, SpeakerChannel, TranscriptResult } from "./stt";
import { ObjectionEngine, Suggestion } from "../assist/objections";
import { assistWithAi, askAssistant, extractChecklist, summarizeCall, CallSummary, CallFlag, TranscriptEntry } from "../assist/ai";
import { INTAKE_CHECKLIST, ChecklistItem } from "../assist/checklist";
import { ScriptEngine, ScriptState } from "../assist/script";
import { computeCaseScore, flagKey, CaseScore } from "../assist/score";
import { scanFastFlags } from "../assist/fastFlags";
import { scanAgentCompliance, detectRecordingDisclosure, detectTextConsent, DISCLOSURE_TIMEOUT_MS } from "../assist/compliance";
import { detectAsk, detectBuyingSignal, evaluateClose, shouldPromptPassengers, AskEvent, CloseContext } from "../assist/closeEngine";
import { scoreCallQa, QaResult } from "../assist/qa";
import { computeConversationMetrics, ConversationMetrics } from "../assist/conversationMetrics";
import { classifyDisposition, DispositionResult } from "../assist/disposition";
import { buildFollowupPlan, FollowupPlan } from "../assist/followup";
import { config } from "../config";

/**
 * Per-call processing pipeline: two STT streams (caller = RingCentral
 * playback, agent = headset mic) plus assist on caller finals.
 *
 * Assist order (latency-first):
 *   1. Playbook keyword match -> instant approved response (no LLM call).
 *   2. LLM draft -> emitted async with a preceding "assist-thinking" event.
 *   3. If no LLM is configured, an unmatched caller question is flagged so
 *      the agent knows to escalate rather than improvise.
 *
 * Background work (latency-independent):
 *   - Every CHECKLIST_INTERVAL_MS, asks the LLM which intake fields the call
 *     has covered so far -> "checklist" event for the UI strip.
 *   - finalize() on call end -> post-call summary for case notes / dashboard.
 *
 * Emits on `bus`:
 *   "transcript"       TranscriptResult
 *   "suggestion"       Suggestion
 *   "assist-thinking"  {} — UI shows a pending card while the LLM runs
 *   "checklist"        ChecklistItem[]
 *   "fields"           Record<string,string> — live caller-card values (deduped)
 *   "flags"            CallFlag[] — live risk/moment flags (deduped)
 *   "score"            CaseScore — live case score + SOL clock (recomputed per pass)
 *   "stt-error"        Error
 */
const MAX_HISTORY = 12;
const MAX_AI_IN_FLIGHT = 2;
const AI_COOLDOWN_MS = 8_000;
const CHECKLIST_INTERVAL_MS = 12_000;
// Dead-air: this long with no transcript activity on either channel nudges
// the agent to re-engage before the caller cools off.
const DEAD_AIR_MS = 6_000;
const DEAD_AIR_POLL_MS = 1_000;
// Speculative assist: when a caller interim stops changing for this long we
// run detection/AI before the final transcript arrives — suggestion lands
// ~endpointing+LLM sooner, so the agent sees it as the caller finishes.
const SPEC_STABLE_MS = 450;
const SPEC_MIN_CHARS = 18;

// Agent asking about other vehicle occupants — bilingual, high precision.
const PASSENGER_ASK_RE =
  /\b(anyone else (in|with)|someone else (in|with)|other (passengers|people|occupants)|were they (hurt|injured)|was anyone else)\b|\b(alguien m[aá]s|otras personas|otros pasajeros|estaban heridos|alguien te acompa\u00f1aba)\b/i;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9áéíóúñü\s]/gi, " ").replace(/\s+/g, " ").trim();
}

/** Same utterance check: either is a prefix of the other beyond a few words. */
function sameUtterance(a: string, b: string): boolean {
  if (!a || !b) return false;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return longer.startsWith(shorter) || shorter.startsWith(longer.slice(0, Math.min(40, longer.length)));
}

export class CallPipeline {
  readonly bus = new EventEmitter();
  private streams: Record<SpeakerChannel, DeepgramLiveStream>;
  private paused = false;
  private history: TranscriptEntry[] = [];
  private fullTranscript: TranscriptEntry[] = [];
  private aiInFlight = 0;
  private lastAiAt = 0;
  private extractedFinals = 0;
  private checklistTimer?: NodeJS.Timeout;
  private finalized = false;
  private specTimer?: NodeJS.Timeout;
  private specForText = "";    // normalized interim the spec run covered
  private specEmitted = false; // a suggestion already fired for that utterance
  private specInFlight = false; // spec AI call still resolving
  private emittedFlags: CallFlag[] = []; // persisted on the call record
  private seenNudges = new Set<string>(); // dedupe empathy/compliance nudges
  private liveFields: Record<string, string> = {};
  private lastScore?: CaseScore;
  private checklistInFlight = false;
  private lastChecklistItems: ChecklistItem[] = [];
  private lastCovered: Record<string, string> = {};
  private lastScriptJson = "";
  private manualScriptDone = new Set<string>();
  private readonly startedAt = Date.now();
  private lastActivityAt = Date.now();
  private deadAirFired = false;
  private deadAirTimer?: NodeJS.Timeout;
  /** Counters for the per-call record (dashboard metrics). */
  suggestionCount = 0;
  finalCount = 0;
  /** Latency observability — speech→card is the number agents actually feel. */
  private latencies = {
    llmMs: [] as number[],              // assist/ask LLM call durations
    extractionMs: [] as number[],       // checklist extraction pass durations
    triggerToCardMs: [] as number[],    // detection trigger -> suggestion emitted
  };
  // --- Conversion engine state (close detection, compliance, consent) ---
  private askEvents: (AskEvent & { at: number })[] = [];
  private buyingSignals = 0;
  private closePromptedAt?: number;
  private closePromptCount = 0;
  private passengerPrompted = false;
  /** Once the deterministic per-final scanner has set consent_to_text (either
      way), the LLM extraction pass must not overwrite it: TCPA revocation
      semantics make the latest deterministic signal authoritative. */
  private consentDeterministic = false;
  private passengerAskedDetected = false;
  private violations: { rule: string; detail: string; at: number }[] = [];
  private seenViolations = new Set<string>();
  private disclosureGiven = false;
  private disclosureNudged = false;

  constructor(
    readonly telephonySessionId: string,
    readonly extensionId: string,
    private objections: ObjectionEngine,
    private getBestPlays?: () => Promise<string[]>,
    private script?: ScriptEngine
  ) {
    this.streams = {
      caller: this.makeStream("caller"),
      agent: this.makeStream("agent"),
    };
    this.streams.caller.open();
    this.streams.agent.open();
    if (config.llmApiKey) {
      this.checklistTimer = setInterval(() => this.refreshChecklist(), CHECKLIST_INTERVAL_MS);
    }
    this.deadAirTimer = setInterval(() => this.checkDeadAir(), DEAD_AIR_POLL_MS);
  }

  private makeStream(speaker: SpeakerChannel): DeepgramLiveStream {
    return new DeepgramLiveStream(
      speaker,
      (r) => this.onTranscript(r),
      (e) => this.bus.emit("stt-error", e)
    );
  }

  private onTranscript(r: TranscriptResult): void {
    this.lastActivityAt = Date.now();
    this.deadAirFired = false;
    this.bus.emit("transcript", r);
    if (r.isFinal) {
      const entry: TranscriptEntry = {
        speaker: r.speaker,
        text: r.text,
        language: r.language,
        at: Date.now(),
        duration: r.duration > 0 ? Math.round(r.duration * 1000) : undefined,
      };
      this.history.push(entry);
      if (this.history.length > MAX_HISTORY) this.history.shift();
      this.fullTranscript.push(entry);
      this.finalCount++;

      // Per-final conversion/compliance scanning — runs regardless of which
      // detection path the utterance later takes (spec, playbook, AI).
      if (!this.paused) {
        if (r.speaker === "agent") this.onAgentFinal(r.text);
        else this.scanCallerSignals(r.text);
      }
    }
    if (r.speaker !== "caller" || this.paused) return;

    if (!r.isFinal) {
      this.scheduleSpeculative(r);
      return;
    }

    clearTimeout(this.specTimer);

    // Fast-path risk scan: high-precision patterns fire in milliseconds —
    // a medical emergency or "I already have a lawyer" can't wait for the
    // next LLM extraction pass (up to 12s out).
    if (!this.paused) {
      const hits = scanFastFlags(r.text);
      if (hits.length && this.mergeFlags(hits.map((h) => h.flag))) {
        this.bus.emit("flags", this.emittedFlags);
      }
    }

    // If the spec run already covered this utterance — emitted a suggestion,
    // or an AI call is still resolving (its emit is what the agent sees) —
    // the final just confirms it. Don't double-fire or burn a second LLM call.
    const norm = normalize(r.text);
    if (this.specForText && sameUtterance(this.specForText, norm)) {
      if (this.specEmitted || this.specInFlight) {
        this.specEmitted = false;
        if (!this.specInFlight) this.specForText = "";
        return;
      }
      this.specForText = ""; // spec produced nothing — fall through to normal path
    }
    this.specEmitted = false;

    const approved = this.objections.detect(r.text, r.language);
    if (approved) {
      this.suggestionCount++;
      this.bus.emit("suggestion", approved);
      return;
    }

    if (config.llmApiKey) {
      this.askAi(r);
    } else {
      const flagged = this.objections.flagQuestion(r.text, r.language);
      if (flagged) this.bus.emit("suggestion", flagged);
    }
  }

  /**
   * Caller paused mid-utterance: if the interim looks like a complete thought,
   * run detection now instead of waiting for the endpointing delay + final.
   */
  private scheduleSpeculative(r: TranscriptResult): void {
    clearTimeout(this.specTimer);
    const norm = normalize(r.text);
    if (norm.length < SPEC_MIN_CHARS) return;
    this.specTimer = setTimeout(() => this.runSpeculative(r), SPEC_STABLE_MS);
  }

  private runSpeculative(r: TranscriptResult): void {
    if (this.finalized || this.paused) return;
    const norm = normalize(r.text);
    this.specForText = norm;

    // Playbook hit on a stable interim: the objection already exists — extra
    // words won't un-say it. Emit immediately (saves the whole endpointing wait).
    const approved = this.objections.detect(r.text, r.language);
    if (approved) {
      this.specEmitted = true;
      this.suggestionCount++;
      this.bus.emit("suggestion", approved);
      return;
    }

    if (!config.llmApiKey) return;
    if (this.aiInFlight >= MAX_AI_IN_FLIGHT || Date.now() - this.lastAiAt < AI_COOLDOWN_MS) return;

    this.aiInFlight++;
    this.specInFlight = true;
    this.lastAiAt = Date.now();
    const triggerAt = Date.now();
    this.bus.emit("assist-thinking", {});
    const plays = this.getBestPlays?.();
    const llmStart = Date.now();
    Promise.resolve(plays)
      .then((p) => assistWithAi(this.history, r.text, r.language, p))
      .then((res) => {
        this.latencies.llmMs.push(Date.now() - llmStart);
        if (!res) return;
        // A different utterance superseded this interim while the call ran.
        if (!sameUtterance(this.specForText, norm)) return;
        this.specEmitted = true;
        this.suggestionCount++;
        this.latencies.triggerToCardMs.push(Date.now() - triggerAt);
        this.bus.emit("suggestion", {
          kind: "ai",
          objectionId: "ai",
          title: res.title,
          language: r.language === "es" ? "es" : "en",
          response: res.response,
          followUp: res.followUp,
          escalate: res.escalate,
          matchedText: r.text,
        } satisfies Suggestion);
      })
      .catch((e) => this.bus.emit("stt-error", e))
      .finally(() => {
        this.aiInFlight--;
        this.specInFlight = false;
      });
  }

  private askAi(r: TranscriptResult): void {
    const now = Date.now();
    if (this.aiInFlight >= MAX_AI_IN_FLIGHT || now - this.lastAiAt < AI_COOLDOWN_MS) {
      const flagged = this.objections.flagQuestion(r.text, r.language);
      if (flagged) this.bus.emit("suggestion", flagged);
      return;
    }
    this.aiInFlight++;
    this.lastAiAt = now;
    const llmStart = Date.now();
    this.bus.emit("assist-thinking", {});
    Promise.resolve(this.getBestPlays?.())
      .then((p) => assistWithAi(this.history, r.text, r.language, p))
      .then((res) => {
        this.latencies.llmMs.push(Date.now() - llmStart);
        if (!res) return;
        const suggestion: Suggestion = {
          kind: "ai",
          objectionId: "ai",
          title: res.title,
          language: r.language === "es" ? "es" : "en",
          response: res.response,
          followUp: res.followUp,
          escalate: res.escalate,
          matchedText: r.text,
        };
        this.suggestionCount++;
        this.latencies.triggerToCardMs.push(Date.now() - now);
        this.bus.emit("suggestion", suggestion);
      })
      .catch((e) => this.bus.emit("stt-error", e))
      .finally(() => this.aiInFlight--);
  }

  /** Agent tapped a pending script step to mark it done manually. */
  markScriptStepDone(stepId: string): void {
    if (this.finalized || !stepId) return;
    this.manualScriptDone.add(stepId.slice(0, 64));
    this.refreshScript();
  }

  /**
   * Agent-corrected lead-sheet value (they fixed a misspelled name, a wrong
   * date). Agent edits beat both deterministic and LLM extraction: the human
   * is the authority. Tracked so extraction passes never revert a correction.
   */
  private agentEditedFields = new Set<string>();
  setField(field: string, value: string): void {
    if (this.finalized || !field) return;
    const key = field.slice(0, 64);
    const val = value.slice(0, 300);
    this.agentEditedFields.add(key);
    if (this.liveFields[key] === val) return;
    this.liveFields = { ...this.liveFields, [key]: val };
    this.bus.emit("fields", this.liveFields);
  }

  /**
   * Agent-initiated assist: the UI sent a free-text question mid-call.
   * Bypasses detection cooldowns — the agent explicitly asked for help.
   */
  requestAssist(question: string): void {
    if (this.finalized || !config.llmApiKey) return;
    this.bus.emit("assist-thinking", {});
    const history = [...this.history];
    Promise.resolve(this.getBestPlays?.())
      .then((plays) => askAssistant(history, question, undefined, plays))
      .then((res) => {
        if (!res) return;
        this.suggestionCount++;
        this.bus.emit("suggestion", {
          kind: "ai",
          objectionId: `ask-${Date.now()}`,
          title: res.title,
          language: "en",
          response: res.response,
          followUp: res.followUp,
          escalate: res.escalate,
          matchedText: question,
        } satisfies Suggestion);
      })
      .catch((e) => this.bus.emit("stt-error", e));
  }

  /**
   * AGENT final processing — the conversion + compliance sensorium.
   * Runs on every agent utterance, cheap deterministic scans only.
   */
  private onAgentFinal(text: string): void {
    // 1. Compliance guardrails: legal advice, fee quoting, outcome promises,
    //    representation claims, case values, SOL answers. Instant corrective
    //    nudge + recorded for post-call QA gates. Deduped per rule+text so a
    //    flagged phrase doesn't re-nag every pass.
    for (const v of scanAgentCompliance(text)) {
      const key = `${v.rule}:${normalize(v.matchedText).slice(0, 48)}`;
      if (this.seenViolations.has(key)) continue;
      this.seenViolations.add(key);
      this.violations.push({ rule: v.rule, detail: v.detail, at: Date.now() });
      this.suggestionCount++;
      this.bus.emit("suggestion", {
        kind: "compliance",
        objectionId: `compliance-${v.rule}-${this.violations.length}`,
        title: v.detail,
        language: "en",
        response: v.nudge,
        followUp: "",
        escalate: v.severity === "violation",
        matchedText: v.matchedText,
      } satisfies Suggestion);
    }

    // 2. "The ask" detection — the single biggest conversion signal there is.
    const ask = detectAsk(text);
    if (ask) this.askEvents.push({ ...ask, at: Date.now() });

    // 3. Recording/AI disclosure — tracked for QA gates regardless of whether
    //    the live reminder is enabled.
    if (!this.disclosureGiven && detectRecordingDisclosure([text])) {
      this.disclosureGiven = true;
    }

    // 4. Passenger-question detection — once asked, no prompt needed.
    if (!this.passengerAskedDetected && PASSENGER_ASK_RE.test(text)) {
      this.passengerAskedDetected = true;
    }
  }

  /** Caller-final signal scanning: buying readiness + SMS consent (TCPA). */
  private scanCallerSignals(text: string): void {
    if (detectBuyingSignal(text)) {
      this.buyingSignals++;
    }
    // Latest signal wins — a later opt-out MUST override an earlier consent
    // (TCPA revocation semantics), and vice versa if they re-consent.
    const consent = detectTextConsent(text);
    if (consent && consent !== this.liveFields.consent_to_text) {
      this.consentDeterministic = true;
      this.liveFields = { ...this.liveFields, consent_to_text: consent };
      this.bus.emit("fields", this.liveFields);
    }
  }

  /**
   * Close + multi-passenger evaluation — pure logic over live state, runs on
   * the 1s watchdog tick. Never nag: the engine caps prompts per call and
   * enforces cooldowns internally.
   */
  private evaluateCloseState(): void {
    if (this.finalized || this.paused) return;
    const now = Date.now();
    const elapsedMs = now - this.startedAt;

    const ctx: CloseContext = {
      coveredCount: this.lastChecklistItems.filter((i) => i.covered).length,
      totalFields: this.lastChecklistItems.length || INTAKE_CHECKLIST.length,
      scoreValue: this.lastScore?.value ?? 0,
      scoreTier: this.lastScore?.tier ?? "low",
      hasAlertFlags: this.emittedFlags.some((f) => f.severity === "alert"),
      elapsedMs,
      askEvents: this.askEvents,
      buyingSignals: this.buyingSignals,
      closePromptedAt: this.closePromptedAt,
      closePromptCount: this.closePromptCount,
      nowMs: now,
    };
    const prompt = evaluateClose(ctx);
    if (prompt) {
      this.closePromptedAt = now;
      this.closePromptCount++;
      this.suggestionCount++;
      console.log(`[close] ext=${this.extensionId}: ${prompt.reason}`);
      this.bus.emit("suggestion", {
        kind: "close",
        objectionId: `close-${this.closePromptCount}`,
        title: prompt.cardTitle,
        language: "en",
        response: prompt.cardBody,
        followUp: prompt.followUp,
        escalate: false, // a close is a positive moment — never render as alarm
        matchedText: "",
      } satisfies Suggestion);
      return; // one conversion card per tick is plenty
    }

    // Multi-passenger capture: 18–25% of MVA intakes hide additional injured
    // occupants. Once per call, MVA-only, after rapport, never when covered.
    if (!this.passengerPrompted) {
      const incidentText =
        this.liveFields.incident_type ?? this.lastCovered.incident_type ?? "";
      const passengerAsked =
        this.passengerAskedDetected || Boolean(this.liveFields.other_occupants);
      if (
        shouldPromptPassengers({
          incidentTypeText: incidentText,
          passengerAsked,
          elapsedMs,
          alreadyPrompted: this.passengerPrompted,
        })
      ) {
        this.passengerPrompted = true;
        this.suggestionCount++;
        this.bus.emit("suggestion", {
          kind: "nudge",
          objectionId: "passenger-scan",
          title: "Ask about other occupants",
          language: "en",
          response:
            "Was anyone else in the vehicle with you? Were they hurt? Every injured occupant may have their own case — offer to help them too.",
          followUp: "Would they like to hear their options?",
          escalate: false,
          matchedText: "",
        } satisfies Suggestion);
      }
    }

    // Recording-disclosure reminder — off by default: many firms already play
    // automated disclosure in the IVR before the agent picks up. Data is
    // always recorded for QA; the live nudge is a firm-policy decision
    // (DISCLOSURE_NUDGE=1).
    if (
      config.disclosureNudge &&
      !this.disclosureGiven &&
      !this.disclosureNudged &&
      elapsedMs >= DISCLOSURE_TIMEOUT_MS
    ) {
      this.disclosureNudged = true;
      this.bus.emit("suggestion", {
        kind: "compliance",
        objectionId: "disclosure-missing",
        title: "Recording disclosure not yet detected",
        language: "en",
        response:
          "If your opening includes it, mention that this call is recorded — required for callers in all-party-consent states.",
        followUp: "",
        escalate: false,
        matchedText: "",
      } satisfies Suggestion);
    }
  }

  /**
   * Silence watchdog: no transcript activity on either channel for
   * DEAD_AIR_MS -> one nudge per lull (re-arms when speech resumes).
   */
  /** Re-evaluate the dynamic script; emit only when the state changed. */
  private refreshScript(): void {
    if (!this.script?.enabled || this.finalized) return;
    const state: ScriptState = this.script.evaluate({
      covered: this.lastCovered,
      fields: this.liveFields,
      flags: this.emittedFlags,
      elapsedMs: Date.now() - this.startedAt,
      doneIds: this.manualScriptDone,
    });
    const json = JSON.stringify(state);
    if (json !== this.lastScriptJson) {
      this.lastScriptJson = json;
      this.bus.emit("script", state);
    }
  }

  private checkDeadAir(): void {
    this.refreshScript(); // autoAfter steps tick here even with no new speech
    this.evaluateCloseState(); // conversion engine ticks on the same watchdog
    if (this.paused || this.finalized || this.deadAirFired) return;
    if (Date.now() - this.lastActivityAt < DEAD_AIR_MS) return;
    this.deadAirFired = true;
    this.bus.emit("suggestion", {
      kind: "nudge",
      objectionId: "dead-air",
      title: "Re-engage the caller",
      language: "en",
      response:
        "Confirm the next step out loud — ask a question, recap what you have, or offer to schedule the consultation.",
      followUp: "",
      escalate: false,
      matchedText: "",
    } satisfies Suggestion);
  }

  private emitNudge(text: string): void {
    const key = normalize(text);
    if (this.seenNudges.has(key)) return;
    this.seenNudges.add(key);
    this.bus.emit("suggestion", {
      kind: "nudge",
      objectionId: `nudge-${key.slice(0, 24)}`,
      title: "Coaching nudge",
      language: "en",
      response: text,
      followUp: "",
      escalate: false,
      matchedText: "",
    } satisfies Suggestion);
  }

  /**
   * Merge newly detected flags into emittedFlags, deduping by category so the
   * strip shows one chip per issue (newest wording wins). Shared by the fast
   * deterministic scan (per-final, instant) and the LLM extraction pass (~12s).
   * Returns true when anything changed.
   */
  private mergeFlags(incoming: CallFlag[]): boolean {
    let changed = false;
    for (const f of incoming) {
      const key = flagKey(f.label);
      const at = this.emittedFlags.findIndex((x) => flagKey(x.label) === key);
      if (at === -1) this.emittedFlags.push(f);
      else if (this.emittedFlags[at].label !== f.label || this.emittedFlags[at].severity !== f.severity) {
        this.emittedFlags[at] = f;
      } else continue;
      changed = true;
    }
    return changed;
  }

  private refreshChecklist(): void {
    if (this.paused || this.finalized) return;
    // Never overlap extraction passes: a slow LLM would otherwise stack
    // concurrent calls, and an older pass resolving after a newer one can
    // regress checklist/flags state (out-of-order writes).
    if (this.checklistInFlight) return;
    if (this.fullTranscript.length === this.extractedFinals) return;
    // Snapshot the count but only commit it on success — a failed/timed-out
    // pass must not permanently skip the transcripts it never extracted.
    const snapshotFinals = this.fullTranscript.length;
    this.checklistInFlight = true;
    const extractStart = Date.now();
    extractChecklist(this.fullTranscript)
      .then((result) => {
        this.latencies.extractionMs.push(Date.now() - extractStart);
        if (!result) return;
        this.extractedFinals = snapshotFinals;
        const items: ChecklistItem[] = INTAKE_CHECKLIST.map((f) => ({
          id: f.id,
          label: f.label,
          covered: f.id in result.covered,
          detail: result.covered[f.id],
        }));
        this.lastChecklistItems = items;
        this.lastCovered = result.covered;
        this.bus.emit("checklist", items);
        this.refreshScript();
        // Live lead-sheet values — emit only when something changed.
        const changed = Object.entries(result.fields).filter(
          ([k, v]) =>
            this.liveFields[k] !== v &&
            !(k === "consent_to_text" && this.consentDeterministic) &&
            !this.agentEditedFields.has(k)
        );
        if (changed.length) {
          this.liveFields = { ...this.liveFields, ...Object.fromEntries(changed) };
          this.bus.emit("fields", this.liveFields);
        }
        for (const n of result.nudges) this.emitNudge(n.text);
        if (this.mergeFlags(result.flags)) this.bus.emit("flags", this.emittedFlags);
        // Live case score — deterministic signal math over the same inputs.
        const score = computeCaseScore({
          checklist: items,
          fields: this.liveFields,
          flags: this.emittedFlags,
        });
        this.lastScore = score;
        this.bus.emit("score", score);
      })
      .catch(() => {})
      .finally(() => {
        this.checklistInFlight = false;
      });
  }

  /** p50/p90 latency stats + reconnect counts for the call record. */
  metrics(): {
    llmMs: { p50: number; p90: number; n: number };
    extractionMs: { p50: number; p90: number; n: number };
    triggerToCardMs: { p50: number; p90: number; n: number };
    sttReconnects: number;
  } {
    const stat = (xs: number[]) => {
      if (!xs.length) return { p50: 0, p90: 0, n: 0 };
      const s = [...xs].sort((a, b) => a - b);
      const pick = (q: number) => s[Math.min(s.length - 1, Math.floor(s.length * q))];
      return { p50: pick(0.5), p90: pick(0.9), n: s.length };
    };
    return {
      llmMs: stat(this.latencies.llmMs),
      extractionMs: stat(this.latencies.extractionMs),
      triggerToCardMs: stat(this.latencies.triggerToCardMs),
      sttReconnects: this.streams.caller.reconnects + this.streams.agent.reconnects,
    };
  }

  /** Call ended: stop capture; return summary + transcript + coverage for storage. */
  async finalize(): Promise<{
    summary: CallSummary | null;
    transcript: TranscriptEntry[];
    coverage: { covered: number; total: number };
    flags: CallFlag[];
    missingFields: string[];
    score?: CaseScore;
    conversion: {
      askEvents: { type: string; at: number }[];
      closePrompts: number;
      buyingSignals: number;
      violations: { rule: string; detail: string; at: number }[];
      disclosureGiven: boolean;
    };
    fields: Record<string, string>;
    analytics: {
      qa: QaResult;
      convMetrics: ConversationMetrics;
      disposition: DispositionResult;
      followups: FollowupPlan | null;
    };
  } | null> {
    if (this.finalized) return null;
    this.finalized = true;
    clearInterval(this.checklistTimer);
    clearInterval(this.deadAirTimer);
    clearTimeout(this.specTimer);
    this.streams.caller.close();
    this.streams.agent.close();
    const summary = await summarizeCall(this.fullTranscript).catch(() => null);
    // Merge live-extracted caller-card values into the summary fields — the
    // live pass often catches details the one-shot summary misses.
    if (summary) {
      // Empty/"unstated" summary values must not clobber richer live-extracted
      // ones — the summary sees the whole call but the live pass often caught
      // details first. Non-empty summary values still win (holistic view).
      const cleanSummaryFields = Object.fromEntries(
        Object.entries(summary.fields ?? {}).filter(
          ([, v]) => typeof v === "string" && v.trim() !== ""
        )
      );
      summary.fields = { ...this.liveFields, ...cleanSummaryFields };
    }
    const coverage = {
      covered: this.lastChecklistItems.filter((i) => i.covered).length,
      total: this.lastChecklistItems.length || INTAKE_CHECKLIST.length,
    };
    const missingFields = this.lastChecklistItems.length
      ? this.lastChecklistItems.filter((i) => !i.covered).map((i) => i.label)
      : [];
    this.bus.removeAllListeners();
    const conversion = {
      askEvents: this.askEvents.map((a) => ({ type: a.type, at: a.at })),
      closePrompts: this.closePromptCount,
      buyingSignals: this.buyingSignals,
      violations: this.violations,
      disclosureGiven: this.disclosureGiven,
    };
    const fields = { ...this.liveFields };

    // Post-call intelligence — deterministic, evidence-anchored, cheap enough
    // to run on every call: QA gates/scorecard, conversational metrics,
    // outcome classification, and the follow-up cadence the outcome earns.
    const durationMs = Date.now() - this.startedAt;
    const convMetrics = computeConversationMetrics(this.fullTranscript, durationMs);
    const qa = scoreCallQa({
      transcript: this.fullTranscript,
      conversion,
      flags: this.emittedFlags,
      coverage,
      missingFields,
      summary,
      durationMs,
    });
    const disposition = classifyDisposition({
      transcript: this.fullTranscript,
      summary,
      conversion,
      fields,
      flags: this.emittedFlags,
      durationMs,
    });
    const callerLanguage = this.fullTranscript.some(
      (t) => t.speaker === "caller" && (t.language ?? "").toLowerCase().startsWith("es")
    )
      ? "es"
      : "en";
    const followups = buildFollowupPlan({
      disposition: disposition.disposition,
      consentToText: fields.consent_to_text,
      preferredChannel: fields.preferred_channel,
      callerLanguage,
      urgent: summary?.urgent,
    });
    console.log(
      `[analytics] ext=${this.extensionId}: qa=${qa.outcome}/${qa.totalScore} ` +
        `disp=${disposition.disposition}/${disposition.confidence} ` +
        `followups=${followups?.totalAttempts ?? 0}`
    );
    return {
      summary,
      transcript: this.fullTranscript,
      coverage,
      flags: this.emittedFlags,
      missingFields,
      score: this.lastScore,
      conversion,
      fields,
      analytics: { qa, convMetrics, disposition, followups },
    };
  }

  sendAudio(channel: SpeakerChannel, pcm: Buffer): void {
    if (this.paused) return;
    this.streams[channel].send(pcm);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.bus.emit("paused", paused);
  }

  isPaused(): boolean {
    return this.paused;
  }

  dispose(): void {
    this.finalized = true;
    clearInterval(this.checklistTimer);
    clearInterval(this.deadAirTimer);
    clearTimeout(this.specTimer);
    this.streams.caller.close();
    this.streams.agent.close();
    this.bus.removeAllListeners();
  }
}
