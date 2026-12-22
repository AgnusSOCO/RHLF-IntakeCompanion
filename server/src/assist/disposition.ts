import type { CallSummary } from "./ai";

/**
 * Disposition classification — deterministic post-call outcome labeling.
 *
 * Runs once at call end over the full transcript plus the structured signals
 * the pipeline already produced (LLM summary, live ask events, lead-sheet
 * fields, flags). No LLM calls, no I/O, no Date.now() — pure pattern
 * matching over bilingual EN/ES regexes plus structured evidence.
 *
 * Design stance, shared with closeEngine.ts / fastFlags.ts: HIGH PRECISION,
 * endings matter most. Outcome language lives in the LAST portion of the
 * transcript (the close of the call), so commitment/decline patterns scan
 * late speech; identity signals (existing client, wrong number) scan early
 * speech. Structured signals (nextStep, askEvents) corroborate.
 *
 * Rules are ordered by specificity — first match wins:
 *   1. signed                 — terminal conversion outcome, needs offer + acceptance
 *   2. consultation-booked    — firm appointment evidence
 *   3. existing-client        — service call, not a new lead (checked before
 *                               callback because "your case manager will call
 *                               you" shapes otherwise collide)
 *   4. callback-scheduled     — firm callback commitment
 *   5. declined-with-care     — decline + referral (strictly more specific
 *                               than plain not-qualified)
 *   6. not-qualified          — explicit agent decline reasoning
 *   7. spam-or-wrong-number   — no intake content at all
 *   8. needs-followup         — viable intake, no commitment: THE money category
 *                               (22–28% of signings arrive after the 5th contact
 *                               attempt — these callers must not die in a spreadsheet)
 *   9. dropped-unknown        — abrupt ending / caller vanished
 *  10. incomplete             — not enough signal
 *
 * Confidence: each fired signal is strong (weight 1) or weak (weight 0.5).
 * score >= 2 → high, >= 1 → medium, else low — so "2+ independent signals =
 * high" holds for solid evidence while a bare "okay" never inflates it.
 */

export type Disposition =
  | "signed"
  | "consultation-booked"
  | "callback-scheduled"
  | "needs-followup"
  | "not-qualified"
  | "declined-with-care"
  | "existing-client"
  | "spam-or-wrong-number"
  | "dropped-unknown"
  | "incomplete";

export interface DispositionInput {
  transcript: { speaker: "caller" | "agent"; text: string; at?: number }[];
  summary: CallSummary | null;
  conversion: { askEvents: { type: string; at: number }[]; buyingSignals: number };
  fields: Record<string, string>;
  flags: { label: string; severity: string }[];
  durationMs: number;
}

export interface DispositionResult {
  disposition: Disposition;
  confidence: "high" | "medium" | "low";
  reasons: string[];
  signals: string[];
}

// ---------------------------------------------------------------------------
// Patterns — bilingual EN/ES. Las Vegas intake is heavily code-switched.
// ---------------------------------------------------------------------------

const RETAINER_NOUN_EN = String.raw`(?:retainer|agreement|contract|paperwork|paper work|engagement letter|fee agreement|docusign|docu-sign)`;
const RETAINER_NOUN_ES = String.raw`(?:contrato|acuerdo|papeleo)`;

/** Agent first-person offer to send/sign the retainer, EN — strong. */
const RETAINER_SEND_EN = new RegExp(
  String.raw`\b(?:i can|i could|i'll|i will|can i|could i|let me|we can|we could|we'll|we will|i'm going to|i am going to|i'm gonna|i'd like to|would you like me to|do you want me to|i'm|i am)\s+(?:just\s+|go ahead and\s+)?(?:send|sending|text|texting|email|e-mail|emailing|forward|shoot)\b[^.!?;]{0,30}\b` +
    RETAINER_NOUN_EN + String.raw`\b`,
  "i",
);

/** Agent signature framing, EN — "sign the agreement", "sign when you get it". */
const RETAINER_SIGN_EN = new RegExp(
  String.raw`\b(?:sign|e-sign|esign)\s+(?:the\s+|your\s+|that\s+|this\s+)?` +
    RETAINER_NOUN_EN + String.raw`\b|\b` +
    RETAINER_NOUN_EN + String.raw`\b[^.!?;]{0,20}\b(?:for you to sign|to sign right now|for signature|for your signature)\b|\bsign\b[^.!?;]{0,12}\bwhen you (?:get|receive)\b`,
  "i",
);

/** Agent retainer send/sign, ES — co-occurrence window for floating pronouns. */
const RETAINER_ES = new RegExp(
  String.raw`\b(?:env[ií]o|enviar|enviar[eé]|env[ií]e|mandar|mandar[eé]|mando|mandarle|enviarle|firmar|firmarlo|firmarla|firme)\b[^.!?;]{0,40}\b` +
    RETAINER_NOUN_ES + String.raw`\b|\b` +
    RETAINER_NOUN_ES + String.raw`\b[^.!?;]{0,40}\b(?:enviar|mandar|firmar|firme)\b`,
  "i",
);

/** Anti-close advice veto: "don't sign anything from the insurance". */
const SIGN_NEGATION_RE =
  /\b(?:don'?t|do not|never)\s+(?:e-)?sign\b|\bno\s+(?:lo\s+|la\s+|el\s+|ning[uú]n\s+)?firm/i;

/** Caller-side signing completion / explicit sign intent — terminal evidence. */
const CALLER_SIGNED_RE =
  /\b(?:i just signed|i'?ve signed|i already signed|i signed it|i'?m signing it|i'?ll sign it|i will sign it|sign me up|where do i sign|how do i sign|i want to sign|i'?d like to sign)\b|\bya lo firm[eé]\b|\bya firm[eé]\b|\bacabo de firmar|\bvoy a firmar(?:lo|la)?\b|\blo voy a firmar\b|\bya lo firmo\b|\blo firmo\b|\bquiero firmar\b|\bd[oó]nde firmo\b/i;

/** "No estoy listo/lista" is hesitation, not acceptance — the affirmative
 * "estoy listo" nests inside it, so strip before matching strong acceptance. */
const ES_NOT_READY_RE = /\bno\s+estoy\s+list[oa]\b/gi;

function stripEsNegations(text: string): string {
  return text.replace(ES_NOT_READY_RE, " ");
}

/** Strong caller acceptance with explicit forward motion. */
const ACCEPT_STRONG_RE =
  /\b(?:yes|yeah|yep|sure|okay|ok|perfect|sounds good|that works|works for me|please do|go ahead|absolutely|definitely)\b[^.!?;]{0,30}\b(?:sign|send it|do it|ready|move forward|get started)\b|\b(?:sounds good|that works for me|sign me up|let'?s do it|i'?m ready|count me in)\b|\bestoy list[oa]\b|\bvamos a hacerlo\b|\bs[ií]\b[^.!?;]{0,20}\b(?:firmo|firmar|env[ií]a|manda|empecemos)\b|\bde acuerdo\b[^.!?;]{0,20}\b(?:firmo|firmar)\b/i;

/** Bare short affirmative — weak acceptance. Negations/reversals veto it.
 * Trailing politeness ("gracias", "thank you", "bye") is allowed — callers
 * rarely answer a close with a bare monosyllable. */
const AFFIRMATIVE_SHORT_RE =
  /^\s*(?:yes|yeah|yep|sure|okay|ok|perfect|sounds good|that works|works|please do|go ahead|absolutely|fine|alright|thank you|thanks|sí|si|claro|está bien|esta bien|de acuerdo|perfecto|órale|orale|bueno|vale|mándamelo|mandamelo|envíamelo|enviamelo)(?:\s*[,!.?]?\s*(?:thanks|thank you|thank you so much|gracias|muchas gracias|bye|adiós|adios|okay|ok|yes|sí|si|por favor))*[\s.!¡¿?]*$/i;
const ACCEPT_VETO_RE = /\bno\b|\bnot\b|\bdon'?t\b|\bbut\b|\bpero\b|\bhowever\b|\bsin embargo\b/i;

/** Leading-affirmative acceptance: the utterance OPENS with assent and stays
 * short — "yes please, that works" is how people actually accept. Unaccented
 * "si" (also the conditional "if") and fillers like "bueno" are deliberately
 * excluded here; they remain valid as whole-utterance assent only. */
const LEADING_AFFIRMATIVE_RE =
  /^\s*(?:yes|yeah|yep|sure|okay|ok|perfect|perfecto|sounds good|that works|please do|go ahead|absolutely|alright|sí|claro|está bien|esta bien|de acuerdo)\b/i;

/** Weak-acceptance test shared by all scan loops: short, affirmative-led,
 * and free of negation/reversal vocabulary. */
function isWeakAffirmative(text: string): boolean {
  const t = text.trim();
  if (t.length > 60) return false;
  if (!AFFIRMATIVE_SHORT_RE.test(t) && !LEADING_AFFIRMATIVE_RE.test(t)) return false;
  return !ACCEPT_VETO_RE.test(t);
}

/** Consultation CONFIRMED / performative booking, EN+ES — agent speech. The
 * appointment is being made or is already made in this utterance. */
const CONSULT_BOOKED_STRONG_RE =
  /\b(?:consultation|consult|appointment)\s+(?:is|is now|has been|got)?\s*(?:scheduled|booked|set up|locked in|confirmed)\b|\b(?:book|set|get|put|schedule)\s+you\s+(?:up\s+|in\s+|down\s+|in to see\s+)?with\s+(?:the\s+|an\s+|one of our\s+)?(?:attorney|lawyer)s?\b|\bi have you down for\b|\bi'?m (?:booking|scheduling|setting) you\b|\bwe'?ll see you (?:on|tomorrow)\b|\byou'?re (?:all )?set (?:for|to see)\b|\b(?:cita|consulta)\b[^.!?;]{0,15}\b(?:programada|agendada|fijada|confirmada)\b|\bsu cita (?:es|queda|será)\b|\ble voy a agendar\b|\ble agendo\b|\ble programo\b|\bqueda agendada\b/i;

/** Consultation OFFER framing — modal, conditional, not yet booked. Weak:
 * only counts toward the disposition when the caller confirmed. */
const CONSULT_OFFER_WEAK_RE =
  /\b(?:i can|i could|we can|we could|let me|i'd like to|would you like me to|do you want me to|can i)\s+(?:schedule|book|set up|arrange)\b[^.!?;]{0,25}\b(?:consultation|consult|appointment|meeting)\b|\b(?:programar|agendar)\b[^.!?;]{0,20}\b(?:cita|consulta)\b|\bpodemos (?:agendar|programar)\b/i;

/** Callback commitment, EN+ES — agent speech, first-person required. */
const CALLBACK_COMMIT_RE =
  /\b(?:i'll|i will|we'll|we will|we can|i can|let me|i'm going to|i am going to|we're going to|someone will|someone from our (?:office|team) will|one of our (?:attorneys|team|intake specialists) will)\s+(?:call|phone|ring)\s+you\b|\b(?:i'll|i will|we'll|we will)\s+(?:follow up with you|get back to you|reach out to you|call you back|give you a call)\b|\b(?:le|te)\s+(?:vuelvo a llamar|volvemos a llamar|devuelvo la llamada)\b|\bvuelvo a llamar(?:le|te)\b|\b(?:le|te)\s+(?:llamo|llamamos)\s+(?:mañana|pasado mañana|el\s+\w+|esta\s+(?:tarde|noche|mañana)|en\s+(?:la\s+)?(?:tarde|noche|breve|unos?\s+\w+)|al\s+\w+)/i;

/** Time/date reference corroborating a real appointment or callback. */
const TIME_REF_RE =
  /\btomorrow\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}(?::\d{2})\s*(?:am|pm)\b|\bthis (?:afternoon|evening|morning)\b|\bmañana\b|\bpasado mañana\b|\b(?:lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo)\b|\ba las \d{1,2}\b/i;

/** Existing-client references — caller speech, EARLY portion only. */
const EXISTING_CLIENT_RE =
  /\bmy case manager\b|\bmy paralegal\b|\bmy attorney (?:there|at your firm)\b|\bi'?m already a client\b|\bi already signed with you\b|\balready a client of yours\b|\bcalling about my case\b|\bstatus of my case\b|\b(?:an?\s+)?update on my case\b|\bcheck(?:ing)? on my case\b|\bfollow(?:ing)? up on my case\b|\bmy case with you(?:r firm)?\b|\byou(?:r firm)? (?:are|is) (?:already )?handling my case\b|\bthe attorney handling my case\b|\bya soy cliente\b|\bsobre mi caso\b|\bllamo por mi caso\b|\bestatus de mi caso\b|\bestado de mi caso\b|\blleva mi caso\b|\bencargad[oa] de mi caso\b|\bmi caso con ustedes\b|\bya tengo (?:un )?caso con ustedes\b|\bmi abogado de ah[ií]\b|\bsaber de mi caso\b/i;

/** Wrong-number / misdial phrases. */
const WRONG_NUMBER_RE =
  /\bwrong number\b|\byou have the wrong number\b|\byou'?ve got the wrong number\b|\bno one here by that name\b|\bnobody here by that name\b|\bthere'?s no (?:one|body) here (?:by|with|named)\b|\bwho is this\b[^.!?]{0,30}\bwrong\b|\bn[uú]mero equivocado\b|\bse equivoc[oó] de n[uú]mero\b|\best[aá] equivocado\b|\bno vive aqu[ií]\b|\baqu[ií] no vive\b|\bno lo conozco\b|\bno la conozco\b|\bnadie con ese nombre\b/i;

/** Gentle-decline reasoning — agent speech. */
const DECLINE_RE =
  /\bwe (?:don'?t|do not) handle\b|\bnot something we handle\b|\bnot the type of case we\b|\boutside (?:of )?our practice area\b|\bnot (?:within|in) our practice area\b|\bwe'?re unable to (?:take|help|assist)\b|\bwe (?:can'?t|cannot) take (?:your |on )?(?:case|this)\b|\bnot going to be able to help\b|\bwe'?re not able to (?:take|help|assist)\b|\bunable to take your case\b|\bnot a case we can take\b|\bwe can'?t (?:help|assist) you with\b|\bwe cannot (?:help|assist) you with\b|\bit'?s not something (?:the firm|we) can\b|\bno manejamos\b|\bno podemos (?:tomar|llevar|ayudar|asistir|representar)(?:le|lo|la|te)?\b|\bno es algo que manejamos\b|\bfuera de nuestra [aá]rea\b|\bno es el tipo de caso\b|\bno estamos en posici[oó]n de\b|\blamentablemente no (?:podemos|lo)\b/i;

/** Referral-out language — agent speech. */
const REFERRAL_RE =
  /\b(?:we|i) can refer you\b|\brefer you to\b|\blet me refer you\b|\bwe'?d refer you\b|\banother firm that handles\b|\ba firm that (?:specializes in|handles)\b|\brecommend (?:you )?(?:contact|call|reach out to)\b|\bgive you the (?:name|number) of (?:another|a)\b|\bpoint you (?:to|toward)\b|\bte podemos referir\b|\bpodemos referir(?:le|lo|te)\b|\breferir(?:le|lo|te) con\b|\botra firma que maneja\b|\bdarle el n[uú]mero de\b|\brecomendamos que contacte\b|\bpodemos remitirle\b|\ble podemos dar el (?:n[uú]mero|nombre)\b/i;

/** Proper closing courtesies — resolution language. */
const CLOSING_RE =
  /\bthank(?:s| you) for calling\b|\bhave a (?:good|great|nice) (?:day|one|evening|rest)\b|\btake care\b|\bgoodbye\b|\bbye\b|\btalk to you soon\b|\bspeak (?:with you )?soon\b|\bgracias por llamar\b|\bgracias por su llamada\b|\bque tenga buen(?:os)? d[ií]a\b|\bque le vaya bien\b|\bad[ií]os\b|\bhasta luego\b|\bcu[ií]dese\b/i;

/** Caller-vanished / drop signature — agent talking into the void. Bare
 * "hello?" is handled separately because position disambiguates it. */
const DROP_EXPLICIT_RE =
  /\bare you (?:still )?there\b|\bcan you hear me\b|\bhello\?\s*are you\b|\bsigue ah[ií]\b|\bme escucha\b|\bme oye\b/i;

/** Decision deferred — caller explicitly puts off the decision. */
const DEFERRED_RE =
  /\bthink about it\b|\blet me think\b|\btalk to my (?:husband|wife|spouse|family|partner)\b|\bdiscuss (?:it|this) with my\b|\bnot sure (?:yet|right now)\b|\bneed (?:some )?time\b|\bthink it over\b|\bpensarlo\b|\bvoy a pensarlo\b|\bhablar con mi (?:esposo|esposa|familia|pareja)\b|\bconsultarlo\b|\bno estoy segur[oa]\b|\bnecesito tiempo\b/i;

/** Do-not-contact — TCPA-critical caller refusal. */
const DO_NOT_CONTACT_RE =
  /\bstop (?:calling|contacting) me\b|\bdo not (?:call|contact) me\b|\bdon'?t (?:call|contact) me\b|\btake me off (?:your|the) (?:list|calls)\b|\bremove me\b|\bno me llame\b|\bno me llamen\b|\bdeje de llamar\b|\bdejen de llamar\b|\bno me contacten\b/i;

/** nextStep.action classifiers — the structured extraction's own wording. */
const NEXTSTEP_RETAINER_RE = /\bretainer\b|\bsign\b|\be-?sign\b|\bdocusign\b|\bcontract\b|\bagreement\b|\bfee agreement\b|\bcontrato\b|\bfirmar\b|\bacuerdo\b|\bpaperwork\b/i;
const NEXTSTEP_CONSULT_RE = /\bconsult(?:ation)?\b|\bappointment\b|\bmeeting with\b|\bconsulta\b|\bcita\b/i;
const NEXTSTEP_CALLBACK_RE = /\bcall(?:ing)?\s+(?:the\s+)?(?:caller|them|him|her|you|back)\b|\bcallback\b|\bcall back\b|\bfollow.?up\b|\breach out\b|\bllamar\b|\bllamada\b|\bseguimiento\b|\bcontactar\b|\bcontact\b/i;

// ---------------------------------------------------------------------------
// Signal bookkeeping.
// ---------------------------------------------------------------------------

/** Human-readable reason per signal id — each <= 12 words. */
const REASON: Record<string, string> = {
  "retainer-offered": "Agent offered or sent the retainer",
  "retainer-nextstep": "Summary next step is retainer signature",
  "retainer-ask-event": "Retainer ask detected live during call",
  "caller-signed": "Caller said they signed or will sign",
  "caller-accepted": "Caller affirmatively accepted the offer",
  "consult-booking-language": "Agent scheduled or confirmed appointment on call",
  "consult-ask-event": "Consultation ask detected live during call",
  "consult-nextstep": "Summary next step is a consultation",
  "caller-confirmed-appointment": "Caller confirmed the scheduled appointment",
  "time-reference": "Concrete date or time referenced",
  "existing-client-ref": "Caller referenced their ongoing case early",
  "callback-commitment": "Agent committed to a specific callback",
  "callback-ask-event": "Callback ask detected live during call",
  "callback-nextstep": "Summary next step is a callback",
  "caller-agreed": "Caller agreed to the arrangement",
  "decline-language": "Agent explicitly declined the case",
  "referral-language": "Agent referred caller to another firm",
  "wrong-number": "Wrong-number language present",
  "very-short-call": "Call lasted under forty-five seconds",
  "no-intake-content": "No intake content captured",
  "substantial-intake": "Intake substantially happened over three minutes",
  "fields-captured": "Lead-sheet fields were captured",
  "decision-deferred": "Caller deferred the decision explicitly",
  "proper-closing": "Call ended with normal closing courtesies",
  "no-commitment-secured": "No commitment was secured on the call",
  "drop-signature": "Agent left talking into the void",
  "one-sided-ending": "Ending is one-sided with no caller reply",
  "short-mid-duration": "Short-to-middle duration call",
  "no-resolution-language": "No resolution language at the end",
  "do-not-contact": "Caller asked not to be contacted",
  "thin-signal": "Very little usable signal in the record",
};

interface Acc {
  strong: Set<string>;
  weak: Set<string>;
  fire(id: string, weight?: "strong" | "weak"): void;
  has(id: string): boolean;
}

function makeAcc(): Acc {
  const strong = new Set<string>();
  const weak = new Set<string>();
  return {
    strong,
    weak,
    fire(id, weight = "strong") {
      // Strong wins when both fire — never double-count the same id.
      if (weight === "strong") {
        strong.add(id);
        weak.delete(id);
      } else if (!strong.has(id)) {
        weak.add(id);
      }
    },
    has(id) {
      return strong.has(id) || weak.has(id);
    },
  };
}

function confidenceFor(ids: string[], acc: Acc, capLow = false): "high" | "medium" | "low" {
  if (capLow) return "low";
  let score = 0;
  for (const id of ids) {
    if (acc.strong.has(id)) score += 1;
    else if (acc.weak.has(id)) score += 0.5;
  }
  if (score >= 2) return "high";
  if (score >= 1) return "medium";
  return "low";
}

function buildResult(
  disposition: Disposition,
  orderedIds: string[],
  acc: Acc,
  capLow = false,
): DispositionResult {
  const fired = orderedIds.filter((id) => acc.has(id));
  // Machine-readable signals: everything that fired anywhere in detection,
  // classified-relevant ids first for readability.
  const rest = [...acc.strong, ...acc.weak].filter((id) => !fired.includes(id));
  const signals = [...fired, ...rest];
  const reasons = [...new Set(fired.map((id) => REASON[id]).filter(Boolean))].slice(0, 3);
  return {
    disposition,
    confidence: confidenceFor(fired, acc, capLow),
    reasons,
    signals,
  };
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function countCapturedFields(input: DispositionInput): number {
  const merged: Record<string, string> = { ...(input.summary?.fields ?? {}), ...input.fields };
  let n = 0;
  for (const v of Object.values(merged)) {
    if (!v) continue;
    const t = v.trim();
    if (!t || /^not stated/i.test(t)) continue;
    n++;
  }
  return n;
}

function countSubstantiveCallerTurns(input: DispositionInput): number {
  return input.transcript.filter((e) => e.speaker === "caller" && e.text.trim().length >= 25).length;
}

// ---------------------------------------------------------------------------
// Main entry.
// ---------------------------------------------------------------------------

export function classifyDisposition(input: DispositionInput): DispositionResult {
  const acc = makeAcc();
  const entries = input.transcript ?? [];
  const n = entries.length;

  // Portions: endings matter most for outcomes; openings matter for identity.
  const lateStart = n <= 6 ? 0 : Math.floor(n * 0.6);
  const earlyEnd = n <= 6 ? n : Math.max(2, Math.ceil(n * 0.3));
  const late = entries.slice(lateStart);
  const early = entries.slice(0, earlyEnd);

  const fieldCount = countCapturedFields(input);
  const callerTurns = countSubstantiveCallerTurns(input);
  const asks = input.conversion?.askEvents ?? [];

  // ---- Structural intake facts ------------------------------------------
  const substantialIntake = input.durationMs > 180_000 && (fieldCount >= 2 || callerTurns >= 4);
  // Fired only when the intake genuinely happened — a long-but-empty call is
  // not intake, and the id must never read as positive evidence in analytics.
  if (substantialIntake) acc.fire("substantial-intake");
  if (fieldCount >= 1) acc.fire("fields-captured", "weak");

  // ---- Ask events (structured, live-detected) ----------------------------
  for (const ev of asks) {
    if (ev.type === "retainer") acc.fire("retainer-ask-event");
    else if (ev.type === "consult") acc.fire("consult-ask-event");
    else if (ev.type === "callback") acc.fire("callback-ask-event");
  }

  // ---- nextStep (structured, LLM-extracted) ------------------------------
  const nextAction = input.summary?.nextStep?.action ?? "";
  if (nextAction.trim()) {
    if (NEXTSTEP_RETAINER_RE.test(nextAction)) acc.fire("retainer-nextstep");
    else if (NEXTSTEP_CONSULT_RE.test(nextAction)) acc.fire("consult-nextstep");
    else if (NEXTSTEP_CALLBACK_RE.test(nextAction)) acc.fire("callback-nextstep");
  }

  // ---- Transcript scans ----------------------------------------------------
  // Retainer evidence: scan ALL agent speech for offers (the offer moment is
  // what matters), then require caller acceptance AFTER the last offer.
  let lastOfferIdx = -1;
  entries.forEach((e, i) => {
    if (e.speaker !== "agent") return;
    const negated = SIGN_NEGATION_RE.test(e.text);
    if (!negated && (RETAINER_SEND_EN.test(e.text) || RETAINER_SIGN_EN.test(e.text) || RETAINER_ES.test(e.text))) {
      acc.fire("retainer-offered");
      if (i >= lateStart) lastOfferIdx = i;
      else if (lastOfferIdx === -1) lastOfferIdx = i;
    }
  });

  // Caller signing completion — anywhere; inherently the outcome.
  let callerSignedIdx = -1;
  entries.forEach((e, i) => {
    if (e.speaker !== "caller") return;
    if (CALLER_SIGNED_RE.test(e.text)) {
      acc.fire("caller-signed");
      callerSignedIdx = i;
    }
  });

  // Acceptance scan: caller speech after the last retainer offer (or signing).
  // Bare affirmatives only count within a few turns of the offer — a detached
  // "okay" answering a routine question is not consent. Explicit sign-intent
  // is unambiguous at any distance.
  const WEAK_ACCEPT_WINDOW = 4;
  const scanAcceptance = (fromIdx: number, weakWindowEnd: number) => {
    for (let i = Math.max(fromIdx, 0); i < n; i++) {
      const e = entries[i];
      if (e.speaker !== "caller") continue;
      if (CALLER_SIGNED_RE.test(e.text) || ACCEPT_STRONG_RE.test(stripEsNegations(e.text))) {
        acc.fire("caller-accepted");
        return;
      }
      if (i < weakWindowEnd && isWeakAffirmative(e.text)) {
        acc.fire("caller-accepted", "weak");
      }
    }
  };

  const anchorIdx = Math.max(lastOfferIdx, callerSignedIdx - 1);
  if (lastOfferIdx >= 0 || callerSignedIdx >= 0) {
    scanAcceptance(anchorIdx + 1, anchorIdx + 1 + WEAK_ACCEPT_WINDOW);
    // "Ya lo firmé" is itself both signing evidence and consent.
    if (callerSignedIdx >= 0) acc.fire("caller-accepted");
  } else if (acc.has("retainer-nextstep") || acc.has("retainer-ask-event")) {
    // Structured evidence says the retainer moment happened even though the
    // transcript scan never caught the offer phrasing — scan late caller
    // speech for the acceptance on its own.
    scanAcceptance(lateStart, Math.min(lateStart + WEAK_ACCEPT_WINDOW + 2, n));
  }

  // Consultation booking — agent late speech. Confirmation/performative
  // framings are strong evidence; bare modal offers are weak — an offer the
  // caller never accepted is not a booking.
  let consultIdx = -1;
  late.forEach((e) => {
    if (e.speaker !== "agent") return;
    if (CONSULT_BOOKED_STRONG_RE.test(e.text)) {
      acc.fire("consult-booking-language");
      consultIdx = entries.indexOf(e);
    } else if (CONSULT_OFFER_WEAK_RE.test(e.text)) {
      acc.fire("consult-booking-language", "weak");
      consultIdx = entries.indexOf(e);
    }
  });

  // Callback commitment — agent late speech.
  let callbackIdx = -1;
  late.forEach((e) => {
    if (e.speaker === "agent" && CALLBACK_COMMIT_RE.test(e.text)) {
      acc.fire("callback-commitment");
      callbackIdx = entries.indexOf(e);
    }
  });

  // Time references in the late portion corroborate bookings/callbacks.
  const timeInLate = late.some((e) => TIME_REF_RE.test(e.text));

  // Caller confirmation after consult booking or callback commitment. A weak
  // affirmative does not end the scan — a later explicit confirmation still
  // upgrades the evidence.
  const commitAnchor = Math.max(consultIdx, callbackIdx);
  if (commitAnchor >= 0) {
    for (let i = commitAnchor + 1; i < n; i++) {
      const e = entries[i];
      if (e.speaker !== "caller") continue;
      if (
        ACCEPT_STRONG_RE.test(stripEsNegations(e.text)) ||
        /\bi'?ll be there\b|\bsee you (?:then|there)\b|\bah[ií] estar[eé]\b|\bnos vemos\b/i.test(e.text)
      ) {
        acc.fire("caller-confirmed-appointment");
        acc.fire("caller-agreed");
        break;
      }
      if (i < commitAnchor + 1 + WEAK_ACCEPT_WINDOW && isWeakAffirmative(e.text)) {
        acc.fire("caller-confirmed-appointment", "weak");
        acc.fire("caller-agreed", "weak");
      }
    }
  }
  if (timeInLate) acc.fire("time-reference", "weak");

  // Existing-client references — caller EARLY speech.
  for (const e of early) {
    if (e.speaker === "caller" && EXISTING_CLIENT_RE.test(e.text)) {
      acc.fire("existing-client-ref");
      break;
    }
  }

  // Wrong-number phrases — anywhere, mostly caller.
  for (const e of entries) {
    if (WRONG_NUMBER_RE.test(e.text)) {
      acc.fire("wrong-number");
      break;
    }
  }

  // Decline + referral — agent speech anywhere in the transcript. Unlike
  // commitments (which are end-weighted), an explicit decline is decisive
  // wherever it happens — the spec scans agent speech without a portion
  // constraint, and the cascade's precedence ordering (commitments first)
  // protects the rare decline-then-book collision.
  for (const e of entries) {
    if (e.speaker !== "agent") continue;
    if (DECLINE_RE.test(e.text)) acc.fire("decline-language");
    if (REFERRAL_RE.test(e.text)) acc.fire("referral-language");
  }

  // Decision deferred — caller late speech.
  for (const e of late) {
    if (e.speaker === "caller" && DEFERRED_RE.test(e.text)) {
      acc.fire("decision-deferred");
      break;
    }
  }

  // Closing courtesies — either speaker, late portion.
  const hasClosing = late.some((e) => CLOSING_RE.test(e.text));
  if (hasClosing) acc.fire("proper-closing", "weak");
  else if (n > 0) acc.fire("no-resolution-language", "weak");

  // Drop signatures — explicit phrases in final agent speech, or structural.
  // Bare "hello?" is a void-probe ONLY at the very end of the call — at the
  // start it is a greeting, so it requires a position in the last two entries
  // and never within the opening two.
  const tailStart = Math.max(0, n - 3);
  for (let i = tailStart; i < n; i++) {
    const e = entries[i];
    if (e.speaker !== "agent") continue;
    const bareHello = /^\s*(?:hello|hola|hi)\s*\??\s*$/.test(e.text.trim());
    if (bareHello) {
      if (i >= n - 2 && i >= 2) {
        acc.fire("drop-signature");
        break;
      }
      continue;
    }
    if (DROP_EXPLICIT_RE.test(e.text)) {
      acc.fire("drop-signature");
      break;
    }
  }
  // Structural: the final 2+ segments are all the agent with no reply and no
  // closing courtesies — the caller is simply gone.
  if (entries.length >= 2 && !hasClosing) {
    let trailingAgent = 0;
    for (let i = n - 1; i >= 0; i--) {
      if (entries[i].speaker === "agent") trailingAgent++;
      else break;
    }
    if (trailingAgent >= 2) acc.fire("one-sided-ending", "weak");
  }

  // Do-not-contact — caller speech anywhere, or flags.
  const dncInTranscript = entries.some((e) => e.speaker === "caller" && DO_NOT_CONTACT_RE.test(e.text));
  const dncInFlags = (input.flags ?? []).some((f) =>
    /do.?not.?contact|not to be contacted|stop calling|no me llame|deje de llamar/i.test(f.label),
  );
  if (dncInTranscript || dncInFlags) acc.fire("do-not-contact");

  // Deferred decision / proper closing already collected above.

  // =========================================================================
  // Cascade — first match wins.
  // =========================================================================

  // 1. signed — offer evidence AND affirmative response. Caller-side signing
  //    completion satisfies both prongs by itself.
  const offerEvidence =
    acc.has("retainer-offered") || acc.has("retainer-nextstep") || acc.has("retainer-ask-event");
  const acceptedEvidence = acc.has("caller-accepted") || acc.has("caller-signed");
  if ((offerEvidence && acceptedEvidence) || (callerSignedIdx >= 0 && acceptedEvidence)) {
    return buildResult(
      "signed",
      [
        "caller-signed",
        "retainer-offered",
        "caller-accepted",
        "retainer-nextstep",
        "retainer-ask-event",
      ],
      acc,
    );
  }

  // 2. consultation-booked — booking evidence; confirmation lifts confidence.
  //    Weak offer-only transcript evidence needs the caller's confirmation to
  //    classify at all; structured evidence (ask event, nextStep) stands alone.
  const consultClassifiable =
    acc.strong.has("consult-booking-language") ||
    acc.has("consult-ask-event") ||
    acc.has("consult-nextstep") ||
    (acc.weak.has("consult-booking-language") && acc.has("caller-confirmed-appointment"));
  if (consultClassifiable) {
    return buildResult(
      "consultation-booked",
      [
        "consult-booking-language",
        "consult-ask-event",
        "consult-nextstep",
        "caller-confirmed-appointment",
        "time-reference",
      ],
      acc,
    );
  }

  // 3. existing-client — service call, not a lead. Before callback because
  //    "your case manager will call you" shapes otherwise steal the label.
  if (acc.has("existing-client-ref")) {
    return buildResult("existing-client", ["existing-client-ref", "proper-closing", "time-reference"], acc);
  }

  // 4. callback-scheduled — explicit callback commitment.
  if (acc.has("callback-commitment") || acc.has("callback-ask-event") || acc.has("callback-nextstep")) {
    return buildResult(
      "callback-scheduled",
      ["callback-commitment", "callback-ask-event", "callback-nextstep", "caller-agreed", "time-reference"],
      acc,
    );
  }

  // 5. declined-with-care — decline + referral (strictly before not-qualified).
  if (acc.has("decline-language") && acc.has("referral-language")) {
    return buildResult("declined-with-care", ["decline-language", "referral-language", "proper-closing"], acc);
  }

  // 6. not-qualified — explicit agent decline reasoning.
  if (acc.has("decline-language")) {
    return buildResult("not-qualified", ["decline-language", "proper-closing"], acc);
  }

  // 7. spam-or-wrong-number — no intake content at all.
  const contentLight = fieldCount >= 2 || callerTurns >= 3;
  const noIntakeContent = fieldCount === 0 && callerTurns <= 1;
  if (input.durationMs < 45_000) acc.fire("very-short-call", "weak");
  if (noIntakeContent) acc.fire("no-intake-content", "weak");
  const spamByPhrase = acc.has("wrong-number") && !contentLight;
  const spamByBrevity = input.durationMs < 45_000 && noIntakeContent;
  if (spamByPhrase || spamByBrevity) {
    return buildResult("spam-or-wrong-number", ["wrong-number", "very-short-call", "no-intake-content"], acc);
  }

  // 8. needs-followup — intake substantially happened, no commitment. THE money
  //    category: 22–28% of signings land after the 5th contact attempt.
  //    Vetoed when the caller asked not to be contacted (TCPA — never cadence
  //    an opt-out; the transcript's own words close this door).
  if (substantialIntake && !acc.has("do-not-contact")) {
    acc.fire("no-commitment-secured", "weak");
    return buildResult(
      "needs-followup",
      ["substantial-intake", "decision-deferred", "fields-captured", "no-commitment-secured", "proper-closing"],
      acc,
    );
  }

  // 9. dropped-unknown — caller vanished, or short-middle call with nothing
  //    resolved. Do-not-contact endings land here too: the outcome is closed,
  //    just not classifiable as a business result.
  const shortMid = input.durationMs >= 45_000 && input.durationMs <= 240_000;
  if (shortMid) acc.fire("short-mid-duration", "weak");
  if (
    acc.has("drop-signature") ||
    acc.has("do-not-contact") ||
    (acc.has("one-sided-ending") && shortMid) ||
    (shortMid && acc.has("no-resolution-language") && n >= 2)
  ) {
    return buildResult(
      "dropped-unknown",
      ["drop-signature", "one-sided-ending", "do-not-contact", "short-mid-duration", "no-resolution-language"],
      acc,
    );
  }

  // 10. incomplete — not enough signal to classify.
  acc.fire("thin-signal", "weak");
  return buildResult("incomplete", ["thin-signal"], acc, true);
}
