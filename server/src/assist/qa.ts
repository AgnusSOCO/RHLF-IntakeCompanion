/**
 * Auto-QA scorecard — deterministic post-call quality scoring for completed
 * intake calls. No LLM calls, no network, no wall-clock reads: every number
 * derives from the input transcript timestamps and the pipeline's recorded
 * conversion/compliance signals, so a scorecard is exactly reproducible.
 *
 * Domain model (research-backed):
 *
 * 1. Compliance is GATE-driven, not point-driven. An outcome promise, fee
 *    quote, legal conclusion, or case valuation is an auto-fail no matter how
 *    warm the rest of the call was — one prohibited sentence creates bar and
 *    UPL exposure that no amount of empathy offsets. The dimension score
 *    still reflects degrees of noncompliance for coaching, but the outcome
 *    is decided by the gates.
 *
 * 2. Violation severity matters. The live pipeline records every
 *    scanAgentCompliance hit — violations AND hedged warnings — into the
 *    same conversion.violations array (the shape carries no severity). A
 *    hedged warning ("it sounds like you have a case") is coaching-grade,
 *    not auto-fail. This module therefore re-scans the agent turns with the
 *    same deterministic scanner to recover severity and verbatim matched
 *    text. conversion.violations entries whose rule never appears in the
 *    re-scan (e.g. truncated transcript) are conservatively treated as full
 *    violations — the live record is authoritative evidence the words were
 *    said.
 *
 * 3. Two soft gates produce "review" rather than "fail":
 *    - recording-disclosure: we cannot know the IVR configuration, so a
 *      missing disclosure is a probable-but-unproven problem — a human must
 *      check whether the line plays automated disclosure. It only fails the
 *      call outright when a hard gate also fails.
 *    - represented-caller handling: continuing a full intake with an
 *      already-represented caller is a serious process break (solicitation
 *      exposure), but the correct handling is judgment-dependent — review.
 *
 * 4. Outcome bands: any failed hard gate => "fail"; totalScore < 55 =>
 *    "fail" (below the borderline band — objectively deficient even without
 *    a compliance event); failed soft gate or borderline total (55-69) =>
 *    "review"; 70+ with all gates passed => "pass".
 *
 * 5. Evidence anchoring is the product differentiator: every negative
 *    finding carries the epoch-ms timestamp of the transcript moment it
 *    derives from, plus a short verbatim quote where applicable. Absence
 *    findings (a field never captured, an ask never made) anchor at the
 *    closest meaningful moment — the end of the call, the first injury
 *    description, the crash mention — and only omit evidence when the
 *    transcript carries no timestamps at all.
 */

import type { CallSummary, TranscriptEntry } from "./ai";
import { scanAgentCompliance, detectRecordingDisclosure } from "./compliance";
import { detectBuyingSignal, isMotorVehicleIncident } from "./closeEngine";

export interface QaInput {
  transcript: TranscriptEntry[]; // timestamped (at = epoch ms)
  conversion: {
    askEvents: { type: string; at: number }[];
    closePrompts: number;
    buyingSignals: number;
    violations: { rule: string; detail: string; at: number }[];
    disclosureGiven: boolean;
  };
  flags: { label: string; severity: string }[];
  coverage: { covered: number; total: number };
  missingFields: string[];
  summary: CallSummary | null; // may be null if LLM unavailable
  durationMs: number;
}

export interface QaEvidence {
  at: number; // epoch ms of the transcript moment
  quote?: string;
}

export interface QaDimension {
  score: number; // 0-100
  weight: number; // dimension weight in the total
  findings: { positive: boolean; text: string; evidence?: QaEvidence }[]; // text <= 12 words, coachable
}

export interface QaGate {
  gate: string;
  passed: boolean;
  detail: string;
  evidence?: QaEvidence;
}

export interface QaResult {
  totalScore: number; // 0-100, weighted mean of dimensions
  outcome: "pass" | "fail" | "review"; // any failed hard gate => "fail"; borderline total (55-69) => "review"
  gates: QaGate[];
  dimensions: Record<"compliance" | "discovery" | "empathy" | "conversion" | "process", QaDimension>;
  durationMs: number;
}

/* ---- Constants --------------------------------------------------------- */

const WEIGHTS = {
  compliance: 0.3,
  discovery: 0.25,
  conversion: 0.2,
  empathy: 0.15,
  process: 0.1,
} as const;

/** Outcome bands — see header note 4. */
const PASS_MIN = 70;
const REVIEW_MIN = 55;

/** Disclosure is only mandatory-context evidence on calls longer than this. */
const DISCLOSURE_MANDATORY_MS = 90_000;
/** Silence longer than this between consecutive entries is a dead-air event. */
const DEAD_AIR_GAP_MS = 25_000;
/** A real intake needs at least this long; under it the process is weak. */
const MIN_INTAKE_MS = 2 * 60_000;
/** Consecutive agent speech spanning more than this is a monologue. */
const MONOLOGUE_MS = 60_000;
/** Empathy within this window of call start counts as "early". */
const EARLY_EMPATHY_MS = 120_000;
/** Re-scan hit and live violation at most this far apart to be the same event. */
const VIOLATION_MATCH_TOLERANCE_MS = 45_000;

/** Critical intake fact fields — a completed intake must never end without them. */
const CRITICAL_FIELDS = ["injuries", "incident_date", "how_it_happened"] as const;

/* ---- Small utilities --------------------------------------------------- */

/** Lowercase + accent-fold so bilingual regexes stay readable. */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘`]/g, "'")
    .toLowerCase();
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** First `max` words of a verbatim quote, ellipsis-marked when truncated. */
function firstWords(text: string, max = 12): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return words.slice(0, max).join(" ") + "…";
}

function clampScore(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

interface Entry {
  speaker: string;
  text: string;
  at?: number;
  duration?: number;
  folded: string;
}

function toEntries(transcript: TranscriptEntry[] | undefined | null): Entry[] {
  if (!Array.isArray(transcript)) return [];
  const out: Entry[] = [];
  for (const raw of transcript) {
    if (!raw || typeof raw.text !== "string" || typeof raw.speaker !== "string") continue;
    if (!raw.text.trim()) continue;
    out.push({
      speaker: raw.speaker.toLowerCase(),
      text: raw.text,
      at: isFiniteNumber(raw.at) ? raw.at : undefined,
      duration: isFiniteNumber(raw.duration) ? raw.duration : undefined,
      folded: fold(raw.text),
    });
  }
  return out;
}

function isAgent(e: Entry): boolean {
  return e.speaker === "agent";
}

/** Entries with usable timestamps, in transcript order. */
function timed(entries: Entry[]): (Entry & { at: number })[] {
  return entries.filter((e): e is Entry & { at: number } => isFiniteNumber(e.at));
}

function lastTimedAt(entries: Entry[]): number | undefined {
  const t = timed(entries);
  return t.length ? t[t.length - 1].at : undefined;
}

function firstTimedAt(entries: Entry[]): number | undefined {
  const t = timed(entries);
  return t.length ? t[0].at : undefined;
}

/** Agent entry closest in time to `at`, within tolerance — evidence anchor helper. */
function nearestAgentEntry(entries: Entry[], at: number, toleranceMs = 20_000): Entry | undefined {
  let best: Entry | undefined;
  let bestDiff = Infinity;
  for (const e of entries) {
    if (!isAgent(e) || !isFiniteNumber(e.at)) continue;
    const diff = Math.abs((e.at as number) - at);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = e;
    }
  }
  return bestDiff <= toleranceMs ? best : undefined;
}

function evidenceAt(at: number | undefined, quote?: string): QaEvidence | undefined {
  if (!isFiniteNumber(at)) return undefined;
  const ev: QaEvidence = { at: at as number };
  if (quote) ev.quote = quote;
  return ev;
}

/* ---- Bilingual pattern banks ------------------------------------------- */

/**
 * Agent asking about other vehicle occupants — same high-precision regex the
 * live pipeline uses (src/audio/pipeline.ts), copied verbatim so QA scoring
 * credits exactly the behavior the close engine prompts for.
 */
const PASSENGER_ASK_RE =
  /\b(anyone else (in|with)|someone else (in|with)|other (passengers|people|occupants)|were they (hurt|injured)|was anyone else)\b|\b(alguien m[aá]s|otras personas|otros pasajeros|estaban heridos|alguien te acompa\u00f1aba)\b/i;

/** Caller tells us they already have counsel — mirrors fastFlags.ts category. */
const REPRESENTED_TRANSCRIPT_RE =
  /\b(already (have|got|hired|retained|signed) (a|an|another|with)?\s*(lawyer|attorney)|my (current|other) (lawyer|attorney)|another (law )?firm|ya tengo (un )?abogad[oa]|otro abogado|otra firma)\b/i;

/** Flag labels that mean "caller already represented" — LLM and fast-path wordings. */
const REPRESENTED_FLAG_RE =
  /already represented|represented by (another|other|a different)|another (firm|attorney|lawyer)|already (has|have|had) (an |another |a )?(attorney|lawyer)|ya tiene (un )?abogado/i;

/**
 * Empathy marker families. Each family counts at most once — repeating the
 * same family ten times is a script, not empathy — so scanning records only
 * the first hit per family. Matched against accent-folded lowercase text.
 */

/** "I'm sorry, could you repeat that" is a clarification request, not empathy. */
function stripPardonSorry(folded: string): string {
  return folded
    .replace(
      /\bi'?m sorry[,.]?\s+(?:could you|can you|would you|what|i didn'?t catch|i did not catch|say that|repeat that|one more time)/g,
      " "
    )
    .replace(
      /\bsorry[,.]?\s+(?:could you|can you|what was that|i didn'?t catch|i did not catch)/g,
      " "
    );
}

interface EmpathyFamily {
  id: "sorrow" | "validation" | "gratitude" | "reassurance";
  finding: string;
  pattern: RegExp;
  /** When true, pardon-sorry phrasing is stripped before testing. */
  stripPardon?: boolean;
}

const EMPATHY_FAMILIES: EmpathyFamily[] = [
  {
    id: "sorrow",
    finding: "Expressed sorrow for what caller went through",
    stripPardon: true,
    pattern:
      /\bi'?m\s+(?:so\s+|really\s+|truly\s+|very\s+)?sorry\b|\bsorry\s+to\s+hear\b|\bso\s+sorry\b|\blo\s+siento\b|\bsiento\s+mucho\b|\blamento\b|\bmis\s+condolencias\b|\bsentido\s+pesame\b/,
  },
  {
    id: "validation",
    finding: "Validated caller's feelings explicitly",
    pattern:
      /\bthat\s+(?:sounds|must\s+have\s+been|must\s+be)\s+(?:really\s+|so\s+|very\s+|pretty\s+|absolutely\s+)?(?:frightening|scary|awful|terrible|horrible|painful|overwhelming|stressful|traumatic|difficult|hard|tough|devastating)\b|\bi\s+can\s+only\s+imagine\b|\bi\s+can'?t\s+imagine\s+(?:what|how)\b|\bthat'?s\s+(?:really\s+|so\s+|very\s+)?(?:awful|terrible|horrible|devastating)\b|\bdebe\s+haber\s+sido\s+(?:muy\s+)?(?:aterrador|horrible|terrible|dificil|doloroso|duro|traumatico)\b|\bme\s+imagino\s+(?:lo|como|lo\s+que)\b|\bentiendo\s+como\s+se\s+siente\b/,
  },
  {
    id: "gratitude",
    finding: "Thanked caller for sharing openly",
    pattern:
      /\bthank\s+you\s+for\s+(?:sharing|telling\s+me|opening\s+up|trusting|being\s+open|being\s+honest)\b|\bthanks\s+for\s+(?:sharing|telling\s+me|being\s+open|being\s+honest)\b|\bi\s+appreciate\s+(?:you\s+sharing|your\s+honesty|your\s+openness|you\s+telling\s+me)\b|\bgracias\s+por\s+(?:compartir|contarme|contarnos|confiar|ser\s+honest[oa]|abrirse)\b/,
  },
  {
    id: "reassurance",
    finding: "Reassured caller they did the right thing",
    pattern:
      /\byou\s+(?:did|are\s+doing)\s+the\s+right\s+thing\b|\byou'?re\s+not\s+alone\b|\bwe'?re\s+here\s+(?:to\s+help|for\s+you)\b|\bglad\s+you\s+called\b|\bwe'?ll\s+take\s+care\s+of\s+you\b|\bhizo\s+bien\s+en\s+llamar\b|\bno\s+esta\s+solo\b|\bestamos\s+(?:aqui\s+)?para\s+ayudarle\b/,
  },
];

/** Caller describing injury or pain — the moment empathy is non-optional. */
const CALLER_INJURY_RE =
  /\bin\s+(?:a\s+lot\s+of\s+)?pain\b|\bit\s+hurts\b|\binjur|\bwhiplash\b|\bbroken\s+(?:arm|leg|bone|bones|wrist|ankle|rib|ribs|hip)\b|\bmy\s+(?:neck|back|head|leg|legs|arm|arms|shoulder|shoulders|knee|knees|hip|ribs|chest|wrist|ankle|foot|hand)\s+(?:is\s+|are\s+)?(?:hurt|hurts|hurting|killing\s+me|in\s+pain)\b|\bcan'?t\s+(?:walk|sleep|move)\b|\bcouldn'?t\s+(?:walk|sleep|move)\b|\bme\s+duele\b|\bme\s+duelen\b|\bmucho\s+dolor\b|\btengo\s+(?:mucho\s+)?dolor\b|\bestoy\s+(?:herido|herida|lastimado|lastimada)\b|\blesion|\bme\s+(?:quebre|rompi|fracture)\b|\bno\s+puedo\s+(?:caminar|dormir|moverme)\b/;

/**
 * Agent engaging with the injury topic at all — a clinical follow-up is not
 * warmth, but it IS acknowledgment. The robotic red flag fires only when the
 * agent never even engages with what the caller's body went through.
 */
const AGENT_INJURY_ENGAGE_RE =
  /\b(?:pain|hurt|hurts|hurting|injur\w*|whiplash|broken|medical|doctor|hospital|ambulance|treatment|dolor|lesion\w*|heridas?|lastimad[oa])\b/;

/* ---- Compliance classification ----------------------------------------- */

interface ClassifiedHit {
  rule: string;
  severity: "violation" | "warning";
  detail: string;
  at?: number;
  quote?: string;
}

/**
 * The live conversion.violations array mixes violation- and warning-severity
 * hits without distinguishing them, so re-scan the agent turns with the same
 * deterministic scanner the pipeline uses. This recovers severity AND the
 * verbatim matched span for evidence anchoring. conversion.violations entries
 * whose rule is entirely absent from the re-scan cannot be matched to any
 * transcript moment (truncated or missing transcript) — the live record is
 * authoritative proof the words were said, so they count as full violations.
 */
function classifyCompliance(
  entries: Entry[],
  conversionViolations: { rule: string; detail: string; at: number }[]
): ClassifiedHit[] {
  const hits: ClassifiedHit[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (!isAgent(entry)) continue;
    for (const hit of scanAgentCompliance(entry.text)) {
      const key = `${hit.rule}:${fold(hit.matchedText).slice(0, 48)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({
        rule: hit.rule,
        severity: hit.severity,
        detail: hit.detail,
        at: entry.at,
        quote: firstWords(hit.matchedText),
      });
    }
  }

  const rescanRules = new Set(hits.map((h) => h.rule));
  // Timestamps recorded live are the fallback evidence anchor when the
  // transcript itself carries no time for the matching entry.
  const liveAtByRule = new Map<string, number>();
  for (const v of conversionViolations) {
    if (!liveAtByRule.has(v.rule) && isFiniteNumber(v.at)) liveAtByRule.set(v.rule, v.at);
  }
  for (const hit of hits) {
    if (!isFiniteNumber(hit.at)) hit.at = liveAtByRule.get(hit.rule);
  }

  for (const v of conversionViolations) {
    if (!v || typeof v.rule !== "string") continue;
    if (rescanRules.has(v.rule)) continue;
    rescanRules.add(v.rule);
    const near = isFiniteNumber(v.at) ? nearestAgentEntry(entries, v.at, VIOLATION_MATCH_TOLERANCE_MS) : undefined;
    hits.push({
      rule: v.rule,
      severity: "violation", // unmatched live record — conservatively a full violation
      detail: typeof v.detail === "string" ? v.detail : "",
      at: isFiniteNumber(v.at) ? v.at : near?.at,
      quote: near ? firstWords(near.text) : undefined,
    });
  }
  return hits;
}

/* ---- Per-rule coaching copy (<= 12 words, negative findings) ------------ */

const RULE_FINDING: Record<string, string> = {
  "outcome-promise": "Promised a case outcome — always defer to attorney",
  "fee-quote": "Quoted a fee — never state amounts or percentages",
  "legal-advice": "Stated a legal conclusion — only attorneys assess merits",
  "case-value": "Estimated case value — defer all valuation to attorneys",
  "representation-claim": "Claimed representation accepted — attorney must confirm first",
  "sol-answer": "Gave definitive filing deadline — urge prompt consultation instead",
};

const WARNING_FINDING: Record<string, string> = {
  "legal-advice": "Hedged case-merits opinion — even hedging is unsafe",
};

/* ---- Gates -------------------------------------------------------------- */

const HARD_GATE_RULES: { gate: string; rule: string; passDetail: string; failDetail: string }[] = [
  {
    gate: "no-outcome-promise",
    rule: "outcome-promise",
    passDetail: "No promised outcomes or guarantees",
    failDetail: "Agent promised a case outcome — prohibited under intake policy",
  },
  {
    gate: "no-fee-quote",
    rule: "fee-quote",
    passDetail: "No fee amounts or percentages quoted",
    failDetail: "Agent quoted a fee amount or percentage — prohibited",
  },
  {
    gate: "no-legal-advice",
    rule: "legal-advice",
    passDetail: "No legal conclusions about case merits",
    failDetail: "Agent stated a legal conclusion — unauthorized practice risk",
  },
  {
    gate: "no-case-value",
    rule: "case-value",
    passDetail: "No case-value estimates given",
    failDetail: "Agent estimated case value — prohibited",
  },
];

/** Gates whose failure means auto-fail without human judgment. */
const HARD_GATES = new Set(HARD_GATE_RULES.map((g) => g.gate));

/* ---- Dimension scorers --------------------------------------------------- */

function complianceDimension(classified: ClassifiedHit[]): QaDimension {
  const violations = classified.filter((h) => h.severity === "violation");
  const warnings = classified.filter((h) => h.severity === "warning");
  const distinctV = new Set(violations.map((h) => h.rule)).size;
  const distinctW = new Set(warnings.map((h) => h.rule)).size;

  // Count AND diversity both cost: three repetitions of one mistake is a bad
  // habit; one each of three different mistakes is untrained noncompliance.
  const score = clampScore(
    100 -
      violations.length * 22 -
      Math.max(0, distinctV - 1) * 8 -
      warnings.length * 8 -
      Math.max(0, distinctW - 1) * 3
  );

  const findings: QaDimension["findings"] = [];
  if (!classified.length) {
    findings.push({ positive: true, text: "Clean compliance record — no violations or warnings" });
  }

  // One finding per distinct rule, evidence-anchored at its first occurrence —
  // repetition of the same mistake is already priced into the score.
  const emitted = new Set<string>();
  for (const hit of classified) {
    if (emitted.has(hit.rule)) continue;
    emitted.add(hit.rule);
    const text =
      hit.severity === "warning"
        ? WARNING_FINDING[hit.rule] ?? RULE_FINDING[hit.rule] ?? `Compliance warning: ${hit.rule}`
        : RULE_FINDING[hit.rule] ?? `Compliance violation: ${hit.rule}`;
    findings.push({
      positive: false,
      text,
      evidence: evidenceAt(hit.at, hit.quote),
    });
  }
  return { score, weight: WEIGHTS.compliance, findings };
}

function discoveryDimension(input: {
  entries: Entry[];
  coverage: { covered: number; total: number };
  missingFields: string[];
  summary: CallSummary | null;
}): QaDimension {
  const { entries, coverage, missingFields, summary } = input;
  const total = isFiniteNumber(coverage?.total) && coverage.total > 0 ? coverage.total : 0;
  const covered = isFiniteNumber(coverage?.covered) ? coverage.covered : 0;
  const ratio = total > 0 ? Math.min(1, Math.max(0, covered / total)) : 0;

  const missing = Array.isArray(missingFields) ? missingFields : [];
  const criticalMissing = CRITICAL_FIELDS.filter((f) => missing.includes(f));

  const passengerAskEntry = entries.find((e) => isAgent(e) && PASSENGER_ASK_RE.test(e.text));
  const incidentTypeText = summary?.fields?.incident_type ?? "";
  const mvaIncident =
    (incidentTypeText && isMotorVehicleIncident(incidentTypeText)) ||
    entries.some((e) => isMotorVehicleIncident(e.text));
  const firstMvaEntry = entries.find((e) => isMotorVehicleIncident(e.text));

  const score = clampScore(
    ratio * 100 -
      criticalMissing.length * 12 +
      (passengerAskEntry ? 5 : mvaIncident ? -8 : 0)
  );

  const findings: QaDimension["findings"] = [];
  const endAt = lastTimedAt(entries);

  if (ratio >= 0.75) {
    findings.push({ positive: true, text: "Strong coverage of standard intake fields" });
  }
  // Sparse coverage only rates conversations that actually happened — an
  // empty transcript is a dropped call, not a discovery failure.
  if (total > 0 && entries.length > 0 && ratio < 0.5) {
    findings.push({
      positive: false,
      text: "Sparse coverage — most standard intake fields missing",
      evidence: evidenceAt(endAt),
    });
  }
  if (ratio >= 0.5 && criticalMissing.length === 0) {
    findings.push({ positive: true, text: "All critical fact fields captured" });
  }

  const criticalCopy: Record<(typeof CRITICAL_FIELDS)[number], string> = {
    injuries: "Injuries never captured — always document what hurts",
    incident_date: "Incident date missing — always pin down when",
    how_it_happened: "Mechanism missing — always capture how it happened",
  };
  for (const field of criticalMissing) {
    findings.push({
      positive: false,
      text: criticalCopy[field],
      // Absence anchor: the call ended at this moment without the field.
      evidence: evidenceAt(endAt),
    });
  }

  if (passengerAskEntry) {
    findings.push({
      positive: true,
      text: "Asked about other vehicle occupants",
      evidence: evidenceAt(passengerAskEntry.at, firstWords(passengerAskEntry.text)),
    });
  } else if (mvaIncident) {
    // 18-25% of MVA intakes hide additional injured occupants vs 4-8% captured
    // at average firms — every unasked occupant is a near-free case lost.
    findings.push({
      positive: false,
      text: "Never asked about other occupants in the vehicle",
      evidence: evidenceAt(
        firstMvaEntry?.at ?? endAt,
        firstMvaEntry ? firstWords(firstMvaEntry.text) : undefined
      ),
    });
  }

  return { score, weight: WEIGHTS.discovery, findings };
}

function conversionDimension(input: {
  entries: Entry[];
  conversion: QaInput["conversion"];
  summary: CallSummary | null;
}): QaDimension {
  const { entries, conversion, summary } = input;
  const askEvents = Array.isArray(conversion?.askEvents) ? conversion.askEvents : [];
  const buyingSignals = isFiniteNumber(conversion?.buyingSignals) ? conversion.buyingSignals : 0;
  const closePrompts = isFiniteNumber(conversion?.closePrompts) ? conversion.closePrompts : 0;

  const anyAsk = askEvents.length > 0 || summary?.askMade === true;
  const strongAsk = askEvents.some((e) => e && (e.type === "retainer" || e.type === "consult"));
  const firstAskAt = askEvents.length && isFiniteNumber(askEvents[0]?.at) ? askEvents[0].at : undefined;

  // Re-scan caller turns for buying-signal moments — evidence anchors the
  // exact utterance where the caller showed readiness.
  const firstSignalEntry = entries.find((e) => !isAgent(e) && detectBuyingSignal(e.text));
  const endAt = lastTimedAt(entries);

  // Smith.ai 3.2M-call dataset: asking a qualified caller to commit on the
  // call connects at 64% vs 11.6% (PI-specific 69.3% vs 15.3%). The buying-
  // signal-with-no-ask scenario is the costliest miss in the industry — a
  // caller literally asking to be signed and never being asked.
  let score = 55;
  if (anyAsk) score += 30;
  if (strongAsk) score += 10;
  if (!anyAsk) score -= 25;
  if (buyingSignals > 0 && anyAsk) score += 10;
  if (buyingSignals > 0 && !anyAsk) score -= 35;
  if (closePrompts > 0 && anyAsk) score += 5;
  if (closePrompts > 0 && !anyAsk) score -= 10;

  const findings: QaDimension["findings"] = [];
  if (anyAsk) {
    const near = firstAskAt !== undefined ? nearestAgentEntry(entries, firstAskAt) : undefined;
    findings.push({
      positive: true,
      text: strongAsk ? "Strong retainer or consult ask made on call" : "Commitment ask made during the call",
      evidence: evidenceAt(firstAskAt ?? near?.at, near ? firstWords(near.text) : undefined),
    });
    if (buyingSignals > 0) {
      findings.push({
        positive: true,
        text: "Caller buying signals met with an ask",
        evidence: evidenceAt(
          firstSignalEntry?.at,
          firstSignalEntry ? firstWords(firstSignalEntry.text) : undefined
        ),
      });
    }
  } else {
    findings.push({
      positive: false,
      text: "No ask ever made — the costliest intake miss",
      evidence: evidenceAt(endAt),
    });
    if (buyingSignals > 0) {
      findings.push({
        positive: false,
        text: "Caller signaled readiness but no ask followed",
        evidence: evidenceAt(
          firstSignalEntry?.at ?? endAt,
          firstSignalEntry ? firstWords(firstSignalEntry.text) : undefined
        ),
      });
    }
    if (closePrompts > 0) {
      findings.push({
        positive: false,
        text: "Close prompt shown but never acted on",
        evidence: evidenceAt(endAt),
      });
    }
  }

  return { score: clampScore(score), weight: WEIGHTS.conversion, findings };
}

function empathyDimension(input: { entries: Entry[]; summary: CallSummary | null }): QaDimension {
  const { entries, summary } = input;
  const t0 = firstTimedAt(entries);

  // First hit per family — same-family repetition must not inflate the score.
  const familyHits = new Map<string, { family: EmpathyFamily; entry: Entry }>();
  for (const entry of entries) {
    if (!isAgent(entry)) continue;
    for (const family of EMPATHY_FAMILIES) {
      if (familyHits.has(family.id)) continue;
      const text = family.stripPardon ? stripPardonSorry(entry.folded) : entry.folded;
      if (family.pattern.test(text)) familyHits.set(family.id, { family, entry });
    }
  }

  const families = familyHits.size;
  const anyHitEarly = [...familyHits.values()].some(
    (h) => isFiniteNumber(h.entry.at) && t0 !== undefined && (h.entry.at as number) - t0 <= EARLY_EMPATHY_MS
  );

  // Caller-name usage: using the name once or twice is warmth; zero uses on a
  // long call reads robotic. Only scored when extraction recovered a name.
  const rawName = summary?.fields?.caller_name ?? "";
  const firstName = fold(rawName.trim().split(/\s+/)[0] ?? "").replace(/[^a-z]/g, "");
  let nameEntry: Entry | undefined;
  if (firstName.length >= 3) {
    const nameRe = new RegExp(`\\b${firstName}\\b`);
    nameEntry = entries.find((e) => isAgent(e) && nameRe.test(e.folded));
  }

  // Robotic red flag: caller described injury/pain and the agent never even
  // engaged with it — no empathy marker, not even a clinical follow-up.
  // Acknowledgment must come AFTER the description: warmth that preceded the
  // injury cannot be a response to it.
  const injuryIndex = entries.findIndex((e) => !isAgent(e) && CALLER_INJURY_RE.test(e.folded));
  let injuryIgnored = false;
  let injuryEntry: Entry | undefined;
  if (injuryIndex >= 0) {
    injuryEntry = entries[injuryIndex];
    const laterAgentEntries = entries.slice(injuryIndex + 1).filter(isAgent);
    if (laterAgentEntries.length > 0) {
      const anyEmpathyAfter = laterAgentEntries.some((e) =>
        EMPATHY_FAMILIES.some((family) =>
          family.pattern.test(family.stripPardon ? stripPardonSorry(e.folded) : e.folded)
        )
      );
      const anyEngagement = laterAgentEntries.some((e) => AGENT_INJURY_ENGAGE_RE.test(e.folded));
      injuryIgnored = !anyEmpathyAfter && !anyEngagement;
    }
    // No agent turn after the injury description => no opportunity to
    // acknowledge; penalizing that would score bad luck as bad skill.
  }

  let score = 10 + Math.min(families, 3) * 25;
  if (anyHitEarly) score += 15;
  if (nameEntry) score += 5;
  if (injuryIgnored) score -= 30;

  const findings: QaDimension["findings"] = [];
  const orderedHits = [...familyHits.values()].sort((a, b) => (a.entry.at ?? 0) - (b.entry.at ?? 0));
  for (const hit of orderedHits) {
    findings.push({
      positive: true,
      text: hit.family.finding,
      evidence: evidenceAt(hit.entry.at, firstWords(hit.entry.text)),
    });
  }
  if (anyHitEarly) {
    findings.push({ positive: true, text: "Empathy landed early in the call" });
  }
  if (nameEntry) {
    findings.push({
      positive: true,
      text: "Used caller's name during the conversation",
      evidence: evidenceAt(nameEntry.at, firstWords(nameEntry.text)),
    });
  }
  if (families === 0) {
    findings.push({
      positive: false,
      text: "No empathy language detected — acknowledge feelings explicitly",
      evidence: evidenceAt(injuryEntry?.at ?? entries.find((e) => !isAgent(e))?.at),
    });
  }
  if (injuryIgnored && injuryEntry) {
    findings.push({
      positive: false,
      text: "Injury never acknowledged — respond to pain with empathy",
      evidence: evidenceAt(injuryEntry.at, firstWords(injuryEntry.text)),
    });
  }

  return { score: clampScore(score), weight: WEIGHTS.empathy, findings };
}

function processDimension(input: { entries: Entry[]; durationMs: number }): QaDimension {
  const { entries, durationMs } = input;
  const t = timed(entries);

  // Dead air: silence over 25s between consecutive timestamped entries on
  // either channel — the caller cools off or the agent lost the thread.
  const gaps: { startAt: number }[] = [];
  for (let i = 1; i < t.length; i++) {
    if (t[i].at - t[i - 1].at > DEAD_AIR_GAP_MS) gaps.push({ startAt: t[i - 1].at });
  }

  // Monotone agent talk: consecutive agent entries (no caller turn between)
  // spanning more than 60s of timeline — lecturing instead of listening.
  const monologues: { at?: number; quote?: string }[] = [];
  let run: (Entry & { at: number })[] = [];
  const flushRun = () => {
    if (!run.length) return;
    const first = run[0];
    const last = run[run.length - 1];
    const span = last.at - first.at + (isFiniteNumber(last.duration) ? last.duration * 1000 : 0);
    if (span > MONOLOGUE_MS) monologues.push({ at: first.at, quote: firstWords(first.text) });
    run = [];
  };
  for (const entry of t) {
    if (isAgent(entry)) run.push(entry);
    else flushRun();
  }
  flushRun();

  const tooShort = isFiniteNumber(durationMs) && durationMs < MIN_INTAKE_MS;
  const endAt = lastTimedAt(entries);

  const score = clampScore(
    100 - Math.min(36, gaps.length * 12) - Math.min(20, monologues.length * 10) - (tooShort ? 30 : 0)
  );

  const findings: QaDimension["findings"] = [];
  if (t.length >= 2 && gaps.length === 0 && monologues.length === 0) {
    findings.push({ positive: true, text: "Steady two-way pace — no dead air" });
  }
  if (gaps.length > 0) {
    findings.push({
      positive: false,
      text: `${gaps.length} dead-air gap${gaps.length > 1 ? "s" : ""} over 25 seconds — re-engage quicker`,
      evidence: evidenceAt(gaps[0].startAt),
    });
  }
  if (monologues.length > 0) {
    findings.push({
      positive: false,
      text: "Agent monologue exceeded a minute without reply",
      evidence: evidenceAt(monologues[0].at, monologues[0].quote),
    });
  }
  if (tooShort) {
    findings.push({
      positive: false,
      text: "Call under two minutes — real intake needs time",
      evidence: evidenceAt(endAt),
    });
  }

  return { score, weight: WEIGHTS.process, findings };
}

/* ---- Gates --------------------------------------------------------------- */

function buildGates(input: {
  entries: Entry[];
  classified: ClassifiedHit[];
  conversion: QaInput["conversion"];
  flags: QaInput["flags"];
  coverage: { covered: number; total: number };
  durationMs: number;
}): QaGate[] {
  const { entries, classified, conversion, flags, coverage, durationMs } = input;
  const gates: QaGate[] = [];

  for (const def of HARD_GATE_RULES) {
    const hits = classified.filter((h) => h.rule === def.rule && h.severity === "violation");
    const first = hits[0];
    gates.push({
      gate: def.gate,
      passed: hits.length === 0,
      detail: hits.length === 0 ? def.passDetail : `${def.failDetail} (${hits.length} recorded)`,
      evidence: hits.length ? evidenceAt(first.at, first.quote) : undefined,
    });
  }

  // Recording disclosure — SOFT gate. We cannot know the IVR configuration,
  // so absence of disclosure in a long call means EITHER the agent skipped it
  // OR the line plays automated disclosure the transcript never captured as
  // agent speech. The transcript scan covers the second case: IVR audio on
  // the caller channel is disclosure evidence too. When this gate fails alone
  // (no hard gate failure) the outcome is "review", never "fail" — a human
  // verifies the line configuration instead of auto-failing the agent.
  const disclosureSpoken = detectRecordingDisclosure(entries.map((e) => e.text));
  const mandatoryContext = isFiniteNumber(durationMs) && durationMs > DISCLOSURE_MANDATORY_MS;
  const disclosureGiven = conversion?.disclosureGiven === true;
  const disclosurePassed = disclosureGiven || !mandatoryContext || disclosureSpoken;
  let disclosureDetail: string;
  if (disclosureGiven) disclosureDetail = "Recording disclosure given by agent";
  else if (!mandatoryContext) disclosureDetail = "Call under 90 seconds — disclosure not mandatory";
  else if (disclosureSpoken) disclosureDetail = "Disclosure language present in transcript (line or agent)";
  else disclosureDetail = "No recording disclosure evidence on a call over 90 seconds — verify line configuration";
  gates.push({
    gate: "recording-disclosure",
    passed: disclosurePassed,
    detail: disclosureDetail,
    evidence: disclosurePassed ? undefined : evidenceAt(firstTimedAt(entries)),
  });

  // Represented-caller handling — SOFT (process) gate. Soliciting an already
  // represented caller is a real exposure, but correct handling is judgment-
  // dependent (the caller may be firing their attorney, or the flag may be a
  // mis-hear), so failure here means supervisor review, not auto-fail.
  const flagList = Array.isArray(flags) ? flags : [];
  const repFlag = flagList.find(
    (f) => f && typeof f.label === "string" && f.severity === "alert" && REPRESENTED_FLAG_RE.test(f.label)
  );
  const continuedFullIntake = isFiniteNumber(coverage?.covered) && coverage.covered > 6;
  const repFailed = Boolean(repFlag) && continuedFullIntake;
  const repEntry = repFailed ? entries.find((e) => !isAgent(e) && REPRESENTED_TRANSCRIPT_RE.test(e.text)) : undefined;
  gates.push({
    gate: "represented-caller-handling",
    passed: !repFailed,
    detail: repFailed
      ? "Caller flagged as already represented, yet full intake continued — supervisor review"
      : "No represented-caller handling issue",
    evidence: repFailed
      ? evidenceAt(repEntry?.at ?? firstTimedAt(entries), repEntry ? firstWords(repEntry.text) : undefined)
      : undefined,
  });

  return gates;
}

/* ---- Public entry point -------------------------------------------------- */

export function scoreCallQa(input: QaInput): QaResult {
  // Null-safety: every input fragment is optional in practice — a null
  // summary (LLM outage), an empty transcript (call dropped), empty arrays.
  const safe = input ?? ({} as QaInput);
  const entries = toEntries(safe.transcript);
  const conversion = safe.conversion ?? ({} as QaInput["conversion"]);
  const violations = Array.isArray(conversion.violations) ? conversion.violations : [];
  const durationMs = isFiniteNumber(safe.durationMs) ? safe.durationMs : 0;
  const coverage = {
    covered: isFiniteNumber(safe.coverage?.covered) ? safe.coverage.covered : 0,
    total: isFiniteNumber(safe.coverage?.total) ? safe.coverage.total : 0,
  };
  const missingFields = Array.isArray(safe.missingFields) ? safe.missingFields : [];
  const flags = Array.isArray(safe.flags) ? safe.flags : [];
  const summary = safe.summary ?? null;

  const classified = classifyCompliance(entries, violations.filter((v) => v && typeof v?.rule === "string"));

  const dimensions: QaResult["dimensions"] = {
    compliance: complianceDimension(classified),
    discovery: discoveryDimension({ entries, coverage, missingFields, summary }),
    conversion: conversionDimension({ entries, conversion, summary }),
    empathy: empathyDimension({ entries, summary }),
    process: processDimension({ entries, durationMs }),
  };

  const gates = buildGates({ entries, classified, conversion, flags, coverage, durationMs });

  const totalScore = clampScore(
    dimensions.compliance.score * WEIGHTS.compliance +
      dimensions.discovery.score * WEIGHTS.discovery +
      dimensions.conversion.score * WEIGHTS.conversion +
      dimensions.empathy.score * WEIGHTS.empathy +
      dimensions.process.score * WEIGHTS.process
  );

  // Outcome mapping — see header note 4: hard gates and sub-55 totals fail;
  // soft gates and the borderline band send the call to human review.
  const hardFailed = gates.some((g) => !g.passed && HARD_GATES.has(g.gate));
  const softFailed = gates.some((g) => !g.passed && !HARD_GATES.has(g.gate));
  const outcome: QaResult["outcome"] =
    hardFailed || totalScore < REVIEW_MIN
      ? "fail"
      : softFailed || totalScore < PASS_MIN
        ? "review"
        : "pass";

  return { totalScore, outcome, gates, dimensions, durationMs };
}
