/**
 * Close engine — the highest-impact conversion feature in the assist layer.
 *
 * Research backing (Smith.ai 3.2M-call dataset): firms that ask a qualified
 * caller to commit ON THE CALL connect at 64% vs 11.6% (PI-specific: 69.3%
 * vs 15.3%). Morgan & Morgan signs 95%+ of qualified calls with the retainer
 * sent DURING the call. Over half of firms never ask at all.
 *
 * This module answers three questions deterministically, in milliseconds,
 * with no extra LLM calls:
 *   1. detectAsk          — has the agent already made "the ask"? (bilingual)
 *   2. detectBuyingSignal — is the caller signaling readiness?   (bilingual)
 *   3. evaluateClose      — should we prompt the agent to close right now?
 * plus the multi-passenger prompt logic (18–25% of MVA intakes hide additional
 * injured occupants vs 4–8% captured at average firms — near-free cases).
 *
 * Design stance, same as fastFlags.ts: HIGH PRECISION over recall. A false
 * positive here is expensive — a phantom "ask" suppresses the close prompt
 * for the rest of the call, and a false close-prompt trains agents to ignore
 * the cards. Patterns are deliberately specific; the live LLM extraction pass
 * remains the recall backstop.
 *
 * Bilingual EN/ES — Las Vegas intake is heavily code-switched.
 */

// ---------------------------------------------------------------------------
// 1. Ask detection — scans AGENT utterances only (caller speech is out of
//    scope; the pipeline decides which text is passed here).
// ---------------------------------------------------------------------------

export type AskType = "retainer" | "consult" | "callback" | "nextstep";

export interface AskEvent {
  type: AskType;
  /** The exact substring that triggered detection — for logging/analytics. */
  matchedText: string;
}

/**
 * Nouns that mean "the thing you sign to hire us". Bare "documents/documentos"
 * is deliberately excluded — agents also use it for medical releases and
 * insurance letters, which are not commitment moments.
 */
const RETAINER_NOUN_EN = String.raw`(?:retainer|agreement|contract|paperwork|paper work|engagement letter|fee agreement|docusign|docu-sign)`;
const RETAINER_NOUN_ES = String.raw`(?:contrato|acuerdo|papeleo)`;

/**
 * Retainer send-offer, EN. The opener must be an explicit first-person offer
 * modal immediately followed by the send-verb — this is what separates
 *   "I can send you the retainer right now"   (an ask)
 * from
 *   "the insurance company will send you paperwork"  (informational — and
 *   note "will send" is not preceded by a first-person modal here, and
 *   "I think they will send…" never has the modal+verb adjacency either).
 */
const RETAINER_SEND_EN = new RegExp(
  // The opener set includes the question-form close ("Can I send you the
  // retainer?", "would you like me to text the agreement?") — in practice
  // agents ask it as often as they declare it. Precision comes from the
  // noun-lock, not the opener.
  String.raw`\b(?:i can|i could|i'll|i will|can i|could i|let me|we can|we could|we'll|we will|i'm going to|i am going to|i'm gonna|i'd like to|i would like to|i'm happy to|want me to|would you like me to|do you want me to|what i can do is|what we can do is)\s+(?:just\s+|go ahead and\s+)?(?:send|text|email|e-mail|forward|shoot)\b[^.!?;]{0,30}\b` +
    RETAINER_NOUN_EN +
    String.raw`\b`,
  "i",
);

/**
 * Retainer signature framing, EN — either direction:
 *   "sign the agreement", "e-sign the retainer"
 *   "the retainer … for you to sign / for your signature"
 */
const RETAINER_SIGN_EN = new RegExp(
  String.raw`\b(?:sign|e-sign|esign)\s+(?:the\s+|your\s+|that\s+|this\s+)?` +
    RETAINER_NOUN_EN +
    String.raw`\b|\b` +
    RETAINER_NOUN_EN +
    String.raw`\b[^.!?;]{0,20}\b(?:for you to sign|to sign right now|for signature|for your signature)\b`,
  "i",
);

/**
 * Retainer, ES. Object pronouns float in Spanish ("te puedo enviar el
 * contrato", "puedo enviarle el contrato", "le mando el contrato"), so we use
 * a co-occurrence window in either direction over send/sign verbs + nouns.
 */
const RETAINER_ES = new RegExp(
  String.raw`\b(?:enviar|env[ií]o|env[ií]e|enviarle|enviarte|mandar|mando|mandarle|mandarte|firmar|firmarlo|firmarla|firme)\b[^.!?;]{0,40}\b` +
    RETAINER_NOUN_ES +
    String.raw`\b|\b` +
    RETAINER_NOUN_ES +
    String.raw`\b[^.!?;]{0,40}\b(?:para\s+que\s+(?:lo\s+|la\s+)?)?(?:enviar|mandar|firmar|firme|firme(?:lo|la)?)\b`,
  "i",
);

/**
 * Negation guard for signature framings — anti-close advice must not count:
 *   "don't sign anything from the insurance" / "no firme el contrato del seguro"
 * Applied only to sign-based matches; nobody says "don't send the retainer"
 * as advice in this context, and the send patterns are already opener-locked.
 */
const SIGN_NEGATION_RE =
  /\b(?:don'?t|do not|never|not)\s+(?:e-)?sign\b|\bno\s+(?:lo\s+|la\s+|el\s+|ning[uú]n\s+|ninguna\s+)?(?:firmar|firme|firmes|firme(?:lo|la))\b/i;

/**
 * Consultation booking, EN. Requires a scheduling verb in proximity to
 * consultation/appointment — "the consultation is free" is informational and
 * does NOT fire; "your consultation is scheduled for Tuesday" DOES (it is the
 * confirmation of an ask that just happened, which the engine must count).
 */
const CONSULT_EN =
  // NOTE: "make" is deliberately absent from the scheduling verbs — "make
  // sure you keep the appointment" (a medical-care reminder) is a costly
  // false positive, and "schedule/book/set up/arrange" cover the realistic
  // booking phrasings.
  /\b(?:schedule|scheduling|book|booking|set up|setting up|arrange|arranging|line up|lock in)\b[^.!?;]{0,25}\b(?:consultation|consult|appointment|meeting with (?:the\s+)?(?:attorney|lawyer))\b|\b(?:consultation|consult|appointment)\s+(?:is|is now|has been|got)?\s*(?:scheduled|booked|set up|locked in)\b|\b(?:book|set|get|put|schedule)\s+you\s+(?:up\s+|in\s+|down\s+|in to see\s+)?with\s+(?:the\s+|an\s+|one of our\s+)?(?:attorney|lawyer)s?\b/i;

/** Consultation booking, ES — "programar su consulta", "agendar una cita". */
const CONSULT_ES =
  /\b(?:programar|programo|agendar|agendo|hacer|hago|sacar|fijar|poner)\b[^.!?;]{0,20}\b(?:cita|consulta)\b|\b(?:cita|consulta)\b[^.!?;]{0,15}\b(?:programada|agendada|fijada)\b/i;

/**
 * Callback commitment, EN. First-person commitment required — "you can call
 * us anytime" is caller-initiated and does not fire; "I'll call you tomorrow
 * at 2" / "someone from our office will call you" do.
 */
const CALLBACK_EN =
  /\b(?:i'll|i will|we'll|we will|we can|i can|let me|i'm going to|i am going to|we're going to|someone will|someone from our (?:office|team) will|one of our (?:attorneys|team|intake specialists) will)\s+(?:call|phone|ring)\s+you\b|\b(?:i'll|i will|we'll|we will)\s+(?:follow up with you|get back to you|reach out to you|call you back)\b/i;

/** Callback commitment, ES — "le llamo mañana", "te vuelvo a llamar". */
const CALLBACK_ES =
  // Bare "le llamo" is deliberately absent — present-tense "le llamo porque
  // recibimos su solicitud" is the canonical OUTBOUND CALL OPENER, and a
  // minute-1 phantom ask suppresses the close prompt for the whole call.
  // The commitment sense requires a future time reference ("le llamo mañana",
  // "te llamo el lunes"). "volver a llamar" / "devolver la llamada" are safe
  // bare — re-calling is inherently future-directed.
  /\b(?:le|te)\s+(?:vuelvo a llamar|volvemos a llamar|devuelvo la llamada)\b|\bvuelvo a llamar(?:le|te)\b|\b(?:le|te)\s+(?:llamo|llamamos)\s+(?:mañana|pasado mañana|el\s+\w+|esta\s+(?:tarde|noche|mañana)|en\s+(?:la\s+)?(?:tarde|noche|breve|unos?\s+\w+)|al\s+\w+)/i;

/**
 * Next-step offers, EN — the weakest ask tier, and the most collision-prone.
 * Two structural rules keep it precise:
 *   1. bare "let's get started" is NOT a pattern — it is ALSO how agents open
 *      calls ("let's get started, can I get your name?"), and a minute-1
 *      phantom ask suppresses the close prompt for the whole call.
 *   2. every pattern is opener-locked or joint-action-framed. Bare "get you
 *      set up" / "get the ball rolling" collide with conditional or
 *      third-party phrasings — "we'll get the ball rolling once you decide",
 *      "the insurance should get you set up with a rental" — neither of
 *      which is an ask.
 */
const NEXTSTEP_EN =
  /\bshall we get started\b|\blet'?s get (?:you started|started on (?:your|the|this) (?:case|paperwork|process)|the ball rolling|this started|you set up|you signed up)\b|\blet me get you (?:started|set up|signed up|scheduled)\b|\b(?:we can|we could|i can|i could|we'll|we will|i'll|i will|how about we)\s+(?:just\s+)?get you (?:started|set up|signed up|scheduled)\b|\blet'?s (?:move forward|get moving) (?:on|with) (?:your |this |the )?(?:case|claim|paperwork|process)?\b|\b(?:let'?s|let me|we can|i can|we'll|i'll)\s+(?:just\s+)?start (?:the process|your case|the intake process)\b|\b(?:we can|i can|we'll|i'll|let me)\s+take care of (?:everything|all of this|the paperwork) (?:today|right now|now)\b/i;

/** Next-step offers, ES — same collision avoidance: no bare "empecemos". */
const NEXTSTEP_ES =
  /\b(?:empecemos|comencemos)\s+con\s+(?:su|el|tu)\s+(?:caso|proceso|papeleo|contrato)\b|\b(?:seguir|seguimos|vamos|vamos a seguir)\s+adelante\s+con\s+(?:su|el|tu)\s+(?:caso|proceso)?\b|\b(?:empezar|comenzar|iniciar)\s+(?:el\s+proceso|su\s+caso)\b|\bpodemos\s+empezar\s+(?:con\s+)?(?:el\s+proceso|su\s+caso)\b/i;

/**
 * Conditional-decision framing vetoes nextstep matches: "if you decide to
 * hire us, we can start the process" describes what happens AFTER the caller
 * decides — it is process talk, not the ask itself. Applied only to the
 * weakest tier: a conditional retainer offer ("if you decide, I can send you
 * the retainer") is still a genuine commitment move and keeps its match.
 */
const CONDITIONAL_DECISION_RE =
  /\b(?:if|once|when|whenever)\s+you\s+decide\b|\bsi\s+decide(?:s|n)?\b|\bcuando\s+decida(?:s|n)?\b/i;

interface AskRule {
  type: AskType;
  pattern: RegExp;
  /** When true, a sign-negation in the same utterance vetoes the match. */
  negationGuarded?: boolean;
  /** When true, conditional-decision framing vetoes the match. */
  conditionalGuarded?: boolean;
}

/** Priority order: strongest commitment first — first hit wins. */
const ASK_RULES: AskRule[] = [
  { type: "retainer", pattern: RETAINER_SEND_EN },
  { type: "retainer", pattern: RETAINER_SIGN_EN, negationGuarded: true },
  { type: "retainer", pattern: RETAINER_ES, negationGuarded: true },
  { type: "consult", pattern: CONSULT_EN },
  { type: "consult", pattern: CONSULT_ES },
  { type: "callback", pattern: CALLBACK_EN },
  { type: "callback", pattern: CALLBACK_ES },
  { type: "nextstep", pattern: NEXTSTEP_EN, conditionalGuarded: true },
  { type: "nextstep", pattern: NEXTSTEP_ES, conditionalGuarded: true },
];

/**
 * Scan one AGENT final utterance for a commitment move. Returns the strongest
 * ask found, or null. High precision by design — the canonical negative case
 * is "the attorney will review your case" (informational process talk), which
 * must never fire.
 */
export function detectAsk(agentText: string): AskEvent | null {
  if (!agentText || agentText.trim().length < 6) return null;
  const hasSignNegation = SIGN_NEGATION_RE.test(agentText);
  const hasConditionalDecision = CONDITIONAL_DECISION_RE.test(agentText);
  for (const rule of ASK_RULES) {
    const m = agentText.match(rule.pattern);
    if (!m) continue;
    if (rule.negationGuarded && hasSignNegation) continue;
    if (rule.conditionalGuarded && hasConditionalDecision) continue;
    return { type: rule.type, matchedText: m[0] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 2. Caller buying-signal detection.
// ---------------------------------------------------------------------------

/**
 * Readiness phrases, EN. Notable inclusions/exclusions:
 *   - "what happens now/next" is INCLUDED — the spec treats the process
 *     question as a borderline-positive opening (the caller is picturing
 *     themselves in the future with the firm).
 *   - "i'm in" is end-anchored only — otherwise "I'm in a lot of pain" (the
 *     single most common PI-intake utterance shape) false-fires.
 *   - "i'm ready" is safe as a substring because "I'm not ready" never
 *     contains "i'm ready" adjacent.
 */
const BUYING_EN =
  /\bhow (?:do|can) we (?:get started|start|proceed|move forward)\b|\bwhat'?s the next step\b|\bwhat are the next steps\b|\bsign me up\b|\blet'?s do it\b|\blet'?s do this\b|\bi'?m ready\b|\bi am ready\b|\bwhere do i sign\b|\bhow do i sign\b|\bi want to sign\b|\bi'?d like to (?:sign|move forward|get started|proceed)\b|\bi want to (?:move forward|proceed|hire you|go forward)\b|\bwhat do you need from me\b|\bwhat happens now\b|\bwhat happens next\b|\blet'?s get started\b|\bcan we (?:get started|start)\b|\bhow soon can we start\b|\bhow do i hire you\b|\bi'?m in\s*[.!]?\s*$|\bcount me in\b/i;

/**
 * Readiness phrases, ES. "no estoy listo/lista" is a hesitation, not a
 * signal — it is stripped before matching rather than excluded inline,
 * because "estoy listo" inside it would otherwise substring-match.
 */
const BUYING_ES_NEGATION = /\bno\s+estoy\s+list[oa]\b/gi;
const BUYING_ES =
  // NOTE: \b does not treat accented chars as word characters in JS, so
  // "mí" uses a letter-negative-lookahead instead of a trailing \b —
  // matches "de mí" / "de mi" but not "de mis" or "de mil".
  /\bqu[eé]\s+sigue\b|\bqu[eé]\s+sigue\s+ahora\b|\bc[oó]mo\s+empezamos\b|\bc[oó]mo\s+empezar\b|\bquiero\s+firmar\b|\bestoy\s+list[oa]\b|\bc[oó]mo\s+(?:le\s+)?hacemos\b|\bqu[eé]\s+necesitan?\s+de\s+m[ií](?![a-záéíóúñü])|\bqu[eé]\s+necesito\s+hacer\b|\bvamos\s+a\s+hacerlo\b|\bempecemos\b|\bcomencemos\b|\bya\s+quiero\s+(?:firmar|empezar|comenzar)\b|\bquiero\s+(?:empezar|comenzar)\s+ya\b|\bd[oó]nde\s+firmo\b|\bc[oó]mo\s+seguimos\b|\bqu[eé]\s+paso\s+sigue\b|\blisto\s+para\s+(?:firmar|empezar|comenzar)\b/i;

/**
 * Does this CALLER utterance signal readiness to move forward? High
 * precision: neutral information questions ("where is your office?", "how
 * much do you charge?") are not buying signals — cost questions are
 * objection territory, handled by the objection engine instead.
 */
export function detectBuyingSignal(callerText: string): boolean {
  if (!callerText || callerText.trim().length < 4) return false;
  if (BUYING_EN.test(callerText)) return true;
  const stripped = callerText.replace(BUYING_ES_NEGATION, " ");
  return BUYING_ES.test(stripped);
}

// ---------------------------------------------------------------------------
// 3. Close-prompt decision logic — the brain.
// ---------------------------------------------------------------------------

export interface CloseContext {
  coveredCount: number; // checklist fields covered (0-11)
  totalFields: number; // total checklist fields
  scoreValue: number; // 0-100 live case score
  scoreTier: "low" | "warm" | "hot";
  hasAlertFlags: boolean; // any alert-severity live flags (don't close into a crisis)
  elapsedMs: number; // call duration so far
  askEvents: AskEvent[]; // asks already made this call
  buyingSignals: number; // buying signals detected so far
  closePromptedAt?: number; // when we already prompted (ms epoch), if ever
  nowMs: number;
  /**
   * Optional extension beyond the base contract: how many close prompts have
   * fired this call. The hard cap is 2 per call. When absent but
   * closePromptedAt is set, we infer 1 — orchestrators that only track the
   * timestamp get "at most one re-prompt" semantics; orchestrators that pass
   * the real count get exact enforcement.
   */
  closePromptCount?: number;
}

export interface ClosePrompt {
  urgency: "now" | "soon";
  reason: string; // why now, for logging/analytics
  cardTitle: string; // ≤6 words for the UI card
  cardBody: string; // exact assumptive-close language the agent can say (EN)
  followUp: string; // the one question that moves to signature
}

/** Too early — empathy and rapport come first; closing at minute 1 reads as predatory. */
const MIN_ELAPSED_MS = 3 * 60_000;
/** Never re-prompt within 4 minutes of the last card — one well-timed nudge, never nagging. */
const REPROMPT_COOLDOWN_MS = 4 * 60_000;
/** Hot-tier rule additionally requires a mature call. */
const HOT_MIN_ELAPSED_MS = 6 * 60_000;
/** Total prompts per call, hard cap. */
const MAX_PROMPTS_PER_CALL = 2;

/**
 * Card copy. Constraints baked in:
 *   - warm, assumptive, honest — never promises case acceptance ("the
 *     attorney reviews every case" framing instead), never legal conclusions
 *   - the body is literally sayable by the agent as-is
 *   - the followUp is the one question that moves to signature: channel
 *     choice (text vs email) is an either/or commitment question, the classic
 *     assumptive-close mechanic — the caller picking a channel IS the yes.
 */
const BUYING_NOW_CARD = {
  cardTitle: "Close now — caller is ready",
  cardBody:
    "Based on everything you've told me, this is exactly the kind of case we help with. " +
    "Do you have access to text or email right now? I can send the retainer over while " +
    "we're talking and stay on the line with you.",
  followUp: "Would text or email be easier for you?",
};

const HOT_NOW_CARD = {
  cardTitle: "Strong intake — make the ask",
  cardBody:
    "You've given me a really clear picture of what happened, and this is exactly the kind " +
    "of case the attorney reviews every day. Do you have access to text or email right now? " +
    "I can send the retainer over while we're talking and stay on the line with you.",
  followUp: "Would text or email be easier for you?",
};

const WARM_SOON_CARD = {
  cardTitle: "Intake nearly complete — close soon",
  cardBody:
    "Before we wrap up: the attorney personally reviews every case like yours. Let me grab " +
    "the last few details, and if you'd like, I can send everything over while we're still " +
    "talking so you don't have to wait.",
  followUp: "Would you prefer text or email?",
};

/**
 * Should the agent be prompted to close right now? Pure decision logic over
 * the live call state. Gates first (never-prompt conditions), then the
 * tiered trigger rules. Never nag: at most 2 cards per call, at least 4
 * minutes apart, and a re-prompt additionally requires conditions to have
 * strongly improved since the first one.
 */
export function evaluateClose(ctx: CloseContext): ClosePrompt | null {
  // --- Hard gates: never close into these. ---
  // An ask already happened — the agent did their job; any further card is noise.
  if (ctx.askEvents.length > 0) return null;
  // Never close into a crisis: medical emergency, do-not-contact, complaint…
  if (ctx.hasAlertFlags) return null;
  // Too early — rapport first. Closing in minute 1-2 reads as predatory and
  // the intake is never complete enough this early anyway.
  if (ctx.elapsedMs < MIN_ELAPSED_MS) return null;

  // --- Re-prompt discipline: max 2 per call, ≥4 min apart, and only on real improvement. ---
  const promptCount = ctx.closePromptCount ?? (ctx.closePromptedAt !== undefined ? 1 : 0);
  if (promptCount >= MAX_PROMPTS_PER_CALL) return null;
  const isReprompt = promptCount >= 1;
  if (isReprompt) {
    const sinceLast = ctx.nowMs - (ctx.closePromptedAt ?? 0);
    if (sinceLast < REPROMPT_COOLDOWN_MS) return null;
    // "Conditions strongly improved": the caller has shown readiness (the
    // strongest possible change), or the case has matured into a hot,
    // well-covered intake since we first nudged.
    const stronglyImproved =
      ctx.buyingSignals >= 1 || (ctx.scoreTier === "hot" && ctx.coveredCount >= 7);
    if (!stronglyImproved) return null;
  }
  const repromptPrefix = isReprompt ? "re-prompt after cooldown — " : "";

  // --- Trigger rules, strongest first. ---

  // NOW: the caller is telling us they're ready AND the intake has enough
  // substance to close on. Buying signals override tier requirements — a
  // ready caller on a decent intake is the single best close moment there is.
  if (ctx.buyingSignals >= 1 && ctx.coveredCount >= 6) {
    return {
      urgency: "now",
      reason:
        repromptPrefix +
        `buying signal(s)=${ctx.buyingSignals} + coverage ${ctx.coveredCount}/${ctx.totalFields} — caller is ready, assumptive close`,
      ...BUYING_NOW_CARD,
    };
  }

  // NOW: hot, well-covered, mature intake with no ask — the agent is
  // deep into a qualified call and hasn't moved. Time to move.
  if (ctx.scoreTier === "hot" && ctx.coveredCount >= 7 && ctx.elapsedMs >= HOT_MIN_ELAPSED_MS) {
    return {
      urgency: "now",
      reason:
        repromptPrefix +
        `hot tier (score=${ctx.scoreValue}) + coverage ${ctx.coveredCount}/${ctx.totalFields} + elapsed ${Math.round(ctx.elapsedMs / 60000)}m — qualified intake, no ask yet`,
      ...HOT_NOW_CARD,
    };
  }

  // SOON: warm tier, intake nearly complete — prime the agent so the close
  // is in their head before the wrap-up window arrives.
  if (ctx.scoreTier === "warm" && ctx.coveredCount >= 8) {
    return {
      urgency: "soon",
      reason:
        repromptPrefix +
        `warm tier (score=${ctx.scoreValue}) + coverage ${ctx.coveredCount}/${ctx.totalFields} — intake nearly complete, prime the close`,
      ...WARM_SOON_CARD,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// 4. Multi-passenger prompt logic.
//    18–25% of MVA intakes hide additional injured occupants vs 4–8% captured
//    at average firms. Every extra occupant is a near-free additional case.
// ---------------------------------------------------------------------------

/**
 * Is this incident description a motor-vehicle incident? Bilingual core list
 * from the spec (car/auto/crash/collision/truck/uber/lyft/accidente/carro/
 * camión) plus a small set of unambiguous MVA terms common in Vegas intake:
 * "choque" (crash), "troca" (Spanglish for truck — extremely common in
 * Las Vegas ES intake), motorcycle/motocicleta, and English MVA jargon
 * (rear-end, hit and run, 18-wheeler). Bare English "accident" is NOT
 * included — slip-and-falls are "accidents" too; the Spanish "accidente" IS
 * included per spec.
 */
const MVA_RE =
  /\b(?:car|cars|auto|automobile|vehicle|car accident|auto accident|crash|crashed|collision|truck|semi|18[- ]wheeler|big rig|uber|lyft|motorcycle|rear[- ]end(?:ed)?|hit[- ]and[- ]run|motor vehicle|mva|suv|pickup|van|fender[- ]bender|t[- ]boned?)\b|\b(?:carro|carros|cami[oó]n|troca|choque|accidente|motocicleta|moto|veh[ií]culo|camioneta|auto|autom[oó]vil)\b/i;

export function isMotorVehicleIncident(text: string): boolean {
  if (!text) return false;
  return MVA_RE.test(text);
}

/**
 * Fire once per call, only for motor-vehicle incidents, never before minute
 * 2 (rapport first), and never if the passenger question was already asked,
 * the field already covered, or we already showed the prompt.
 */
export function shouldPromptPassengers(args: {
  incidentTypeText: string; // extracted incident_type value or detail, may be ""
  passengerAsked: boolean; // detection already fired or field covered
  elapsedMs: number;
  alreadyPrompted: boolean;
}): boolean {
  if (args.alreadyPrompted) return false; // once per call, period
  if (args.passengerAsked) return false; // already covered — nothing to surface
  if (args.elapsedMs < 2 * 60_000) return false; // rapport first
  if (!args.incidentTypeText) return false; // unknown incident type — no basis
  return isMotorVehicleIncident(args.incidentTypeText);
}
