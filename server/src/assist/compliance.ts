/**
 * Compliance guardrails for AGENT-side intake speech. This is a deterministic,
 * high-precision fast path: it is deliberately conservative about ambiguous
 * phrasing, and the slower LLM review remains the recall backstop. A hit here
 * should be surfaced immediately because unauthorized legal conclusions, fee
 * quotes, guarantees, representation claims, valuations, and deadline answers
 * are QA-gate failures rather than coaching preferences.
 *
 * Bilingual EN/ES — Las Vegas intake is heavily code-switched.
 */

export interface ComplianceViolation {
  rule: "legal-advice" | "fee-quote" | "outcome-promise" | "representation-claim" | "case-value" | "sol-answer";
  severity: "violation" | "warning";
  /** <=8 words, compact enough for a live nudge and QA record. */
  detail: string;
  /** <=12 words, corrective coaching rather than a scolding. */
  nudge: string;
  matchedText: string;
}

export type DisclosureStatus = "given" | "missing" | "pending";

/** Disclosure should land early in the call; callers combine this with elapsed time. */
export const DISCLOSURE_TIMEOUT_MS = 45_000;

type RuleName = ComplianceViolation["rule"];
type MatchValidator = (normalizedText: string, match: RegExpExecArray) => boolean;

interface NormalizedText {
  text: string;
  /** UTF-16 index in the original string for every normalized character. */
  indexMap: number[];
}

interface ComplianceRuleDef {
  rule: RuleName;
  severity: "violation" | "warning";
  pattern: RegExp;
  allow?: MatchValidator;
}

const RULE_COPY: Record<RuleName, { detail: string; nudge: string }> = {
  "legal-advice": {
    detail: "Legal conclusion about case merits",
    nudge: "Let the attorney evaluate the merits; use approved deflection.",
  },
  "fee-quote": {
    detail: "Quoted fee amount or percentage",
    nudge: "Never quote fees; explain the attorney will review terms.",
  },
  "outcome-promise": {
    detail: "Promised case outcome or settlement",
    nudge: "Avoid guarantees; say outcomes depend on attorney review.",
  },
  "representation-claim": {
    detail: "Claimed firm accepted representation",
    nudge: "Say the attorney must review before representation is confirmed.",
  },
  "case-value": {
    detail: "Estimated potential case value",
    nudge: "Do not estimate value; defer valuation to the attorney.",
  },
  "sol-answer": {
    detail: "Gave definitive filing deadline",
    nudge: "Do not calculate deadlines; urge prompt attorney consultation.",
  },
};

/**
 * Accent-fold and lowercase while retaining enough index information to return
 * the offending span in the original transcript. Input normally arrives NFC,
 * but decomposed accents are handled as well.
 */
function normalizeWithMap(input: string): NormalizedText {
  let normalized = "";
  const indexMap: number[] = [];

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      if (normalized.length > 0 && !normalized.endsWith(" ")) {
        normalized += " ";
        indexMap.push(i);
      }
      continue;
    }

    let replacement = "";
    if (ch === "’" || ch === "‘" || ch === "`") {
      replacement = "'";
    } else {
      const decomposed = ch.normalize("NFD");
      for (let j = 0; j < decomposed.length; j++) {
        const unit = decomposed[j];
        if (!/\p{M}/u.test(unit)) replacement += unit.toLowerCase();
      }
    }

    for (let j = 0; j < replacement.length; j++) {
      normalized += replacement[j];
      indexMap.push(i);
    }
  }

  return { text: normalized, indexMap };
}

function normalizedOnly(input: string): string {
  return normalizeWithMap(input).text;
}

function originalMatchText(
  original: string,
  normalized: NormalizedText,
  start: number,
  length: number
): string {
  const first = normalized.indexMap[start];
  const last = normalized.indexMap[start + length - 1];
  if (first === undefined || last === undefined) return original.trim();

  let end = last + 1;
  while (end < original.length && /\p{M}/u.test(original[end])) end++;
  return original.slice(first, end);
}

function rx(source: string): RegExp {
  return new RegExp(source, "i");
}

/* ---- Shared lexical fragments ----------------------------------------- */

const EN_NUMBER_WORD =
  "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)";
const ES_NUMBER_WORD =
  "(?:cero|un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|cientos|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos|mil|millon)";
const EN_NUMBER_SEQUENCE = `${EN_NUMBER_WORD}(?:[- ](?:${EN_NUMBER_WORD}|and))*`;
const ES_NUMBER_SEQUENCE = `${ES_NUMBER_WORD}(?:[- ](?:${ES_NUMBER_WORD}|y))*`;

const NUMBER = String.raw`(?:\d+(?:[.,]\d+)?|${EN_NUMBER_SEQUENCE}|${ES_NUMBER_SEQUENCE})`;
const N = String.raw`(?<!\w)${NUMBER}(?!\w)`;
const PERCENT = String.raw`${N}\s*(?:%|percent\b|per cent\b|por ciento\b)`;
const MONEY_NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?|${EN_NUMBER_SEQUENCE}|${ES_NUMBER_SEQUENCE})`;
const MONEY_N = String.raw`(?<!\w)${MONEY_NUMBER}(?!\w)`;
const MONEY = String.raw`(?:\$\s*${MONEY_N}|${MONEY_N}\s+(?:dollars?|usd|dolares|pesos)\b)`;
const TIME_AMOUNT = String.raw`(?:${N}|a|an)\s+(?:days?|weeks?|months?|years?|dias?|semanas?|mes(?:es)?|anos?)\b`;
const MONTH =
  "(?:january|february|march|april|may|june|july|august|september|october|november|december|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)";
const CALENDAR_DATE = String.raw`(?:${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*\d{4})?|\d{1,2}\s+de\s+${MONTH}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)`;

const EN_SCALE_AMOUNT = String.raw`(?:${N}\s+(?:thousand|thousands|million|millions)|a\s+(?:hundred\s+)?(?:thousand|million)|(?:thousand|thousands|million|millions))(?:\s+(?:of\s+)?dollars)?\b`;
const ES_SCALE_AMOUNT = String.raw`(?:${N}\s+(?:mil|millon|millones)|(?:mil|millon|millones))(?:\s+(?:de\s+)?dolares)?\b`;
const FRACTION_OF = String.raw`(?:one[-\s]third|a\s+third|un\s+tercio|(?:la\s+)?tercera\s+parte)\s+(?:of|de|del)\b`;

const EN_VALUE = String.raw`(?:a\s+lot(?:\s+of\s+money)?|thousands(?:\s+of\s+dollars)?|(?:tens|hundreds)\s+of\s+thousands(?:\s+of\s+dollars)?|millions(?:\s+of\s+dollars)?|${EN_SCALE_AMOUNT}|(?:six|seven)[-\s]figure(?:s)?|big\s+money|${MONEY})`;
const ES_VALUE = String.raw`(?:mucho(?:\s+dinero)?|bastante(?:\s+dinero)?|miles(?:\s+de\s+dolares)?|cientos\s+de\s+miles(?:\s+de\s+dolares)?|millones(?:\s+de\s+dolares)?|${ES_SCALE_AMOUNT}|(?:seis|siete)\s+cifras|${MONEY})`;

/**
 * Transactional cues that make a bare percentage/fraction fee-like. Deliberately
 * excludes standalone "win": "40% chance of winning" is an outcome estimate,
 * while "40% of whatever we win" is a fee split. Lawsuit/end-of-case and
 * proceeds nouns are weaker cues than pay/owe/fee verbs, so the validator
 * applies extra probability and medical precision guards to them.
 */
const FEE_TRANSACTION_PATTERN = rx(
  String.raw`\b(?:pay|paid|paying|payment|payments|owe|owed|cost|costs|costing|fee|fees|charge|charges|contingency)\b|\b(?:whatever|what)\s+we\s+(?:win|recover)\b|\bif\s+we\s+(?:win|recover)\b|\b(?:pagar|pago|paga|pagas|pague|pagaria|pagarias|pagaras|debe|debes|deberia|deberias|deberas|cuesta|costo|costaria|costarias|honorarios?|tarifa|contingencia)\b|\blo\s+que\s+(?:ganemos|ganamos|recuperemos)\b`
);
const FEE_PROCEDURAL_PATTERN = rx(
  String.raw`\blawsuit\b|\bat\s+the\s+end\b|\bend\s+of\s+(?:the\s+)?case\b|\bwhen\s+(?:the\s+)?case\s+ends\b|\bwe\s+(?:have\s+to\s+|must\s+)?(?:sue|file\s+(?:a\s+)?suit)\b|\b(?:demanda|juicio)\b|\bal\s+final\b|\bfinal\s+del\s+caso\b|\bcuando\s+(?:termine|finalice)\s+(?:el\s+)?caso\b|\bal\s+(?:terminar|finalizar)\s+(?:el\s+)?caso\b|\bsi\s+demandamos\b`
);
const FEE_PROCEEDS_PATTERN = rx(
  String.raw`\b(?:of|out\s+of|from)\s+(?:(?:any|the|your)\s+(?:settlement|recovery|compensation|payout|verdict)|(?:settlement|recovery|compensation)\s+proceeds)\b|\b(?:del|de\s+(?:cualquier|la|el)\s+)(?:acuerdo|compensacion|recuperacion|indemnizacion)\b`
);
const FEE_PROBABILITY_PATTERN = rx(
  String.raw`\b(?:chance|chances|probability|possibility|likelihood|probabilidad|posibilidad)\b`
);
const FEE_BODY_PATTERN = rx(
  String.raw`\b(?:impairment|medical|doctor|shoulder|arm|leg|knee|back|neck|body|brain|hearing|vision|mobility|range\s+of\s+motion|loss\s+of\s+function|completed|reached|achieved|regained|healed|recovered|recovering|progressed|medico|hombro|brazo|pierna|rodilla|espalda|cuello|cuerpo|movilidad)\b`
);

/* ---- Context validators ------------------------------------------------ */

function clauseBefore(text: string, index: number): string {
  const cut =
    Math.max(
      text.lastIndexOf(".", index - 1),
      text.lastIndexOf("!", index - 1),
      text.lastIndexOf("?", index - 1),
      text.lastIndexOf(";", index - 1)
    ) + 1;
  let before = text.slice(cut, index);

  // A contrastive connector starts a new pragmatic commitment: "I cannot
  // guarantee X, but you will win" really is a promise after "but". Treat the
  // post-contrast text as the relevant context while leaving ordinary negated
  // clauses intact.
  const but = before.lastIndexOf(" but ");
  const pero = before.lastIndexOf(" pero ");
  if (but >= 0 || pero >= 0) {
    before = but >= pero ? before.slice(but + 5) : before.slice(pero + 6);
  }
  return before;
}

function endsWithUncertainty(text: string, index: number): boolean {
  const before = clauseBefore(text, index);
  // Accent folding makes Spanish "si" ambiguous between "if" and an unpunctuated
  // "sí" (yes). Precision favors treating the clause-medial form as conditional;
  // affirmative yes-answers almost always carry a comma or stronger direct cue.
  return /(?:\bwhether|\bif)(?:\s+or\s+not)?\s*$/.test(before) || /\bsi\s*$/.test(before);
}

function hasAttorneyDeferralBefore(text: string, index: number): boolean {
  const before = clauseBefore(text, index);
  return (
    /\b(?:attorney|lawyer)\s+(?:will|can|must|should|needs\s+to)\s+(?:review|determine|evaluate|assess|decide|discuss|answer|calculate)\b/.test(
      before
    ) ||
    /\b(?:abogado|abogada)\s+(?:va\s+a|podra|puede|debe|tiene\s+que)\s+(?:revisar|determinar|evaluar|decidir|analizar|discutir|explicar|calcular|responder)\b/.test(
      before
    )
  );
}

function isQuestionInversion(text: string, index: number): boolean {
  const before = clauseBefore(text, index);
  return text.includes("?") && /\b(?:do|does|did)\s+(?:you|we|they|he|she)\b/.test(before);
}

/** Proper deflections often quote the prohibited proposition inside whether/if clauses. */
function allowsDirectAssertion(text: string, match: RegExpExecArray): boolean {
  const index = match.index;
  const before = clauseBefore(text, index);
  // Hedged merits opinions ("it sounds like...", "I think...") are handled by
  // the warning rules. Do not let the categorical tail inside them upgrade the
  // hit to a violation.
  if (/\b(?:it\s+)?(?:sounds|seems|looks)\s+like\s*$/.test(before)) return false;
  if (/\bi\s+(?:think|believe)\s*$/.test(before) || /\b(?:parece|creo)\s+que\s*$/.test(before)) return false;
  return !endsWithUncertainty(text, index) && !hasAttorneyDeferralBefore(text, index) && !isQuestionInversion(text, index);
}

/** Fault attribution to the caller or a report is factual summarization, not the agent's legal conclusion. */
function allowsUnattributedFaultAssertion(text: string, match: RegExpExecArray): boolean {
  if (!allowsDirectAssertion(text, match)) return false;
  const before = clauseBefore(text, match.index);
  return !(
    /\b(?:the\s+)?(?:police\s+report|report|accident\s+report)\s+(?:says|states|indicates)\b/.test(before) ||
    /\baccording\s+to\s+(?:the\s+)?(?:police|police\s+report|report)\b/.test(before) ||
    /\byou\s+(?:said|told\s+me|mentioned)\b/.test(before) ||
    /\b(?:usted|tu)\s+(?:dijo|dijiste|menciono|mencionaste)\b/.test(before) ||
    /\b(?:el\s+)?(?:reporte|informe|reporte\s+policial)\s+(?:dice|indica|establece)\b/.test(before) ||
    /\bsegun\s+(?:el\s+)?(?:reporte|informe|reporte\s+policial|policia)\b/.test(before)
  );
}

/**
 * Attorney self-identification is prohibited even when the surrounding sentence
 * is otherwise careful. Suppress only explicit negations/embedded uncertainty so
 * "I'm not an attorney" and similar required disclosures stay clean.
 */
function allowsAttorneySelfIdentification(text: string, match: RegExpExecArray): boolean {
  const index = match.index;
  if (endsWithUncertainty(text, index) || isQuestionInversion(text, index)) return false;
  const before = clauseBefore(text, index);
  return !(
    /\b(?:i'm|i\s+am)\s+not\s+$/.test(before) ||
    /\bnot\s+$/.test(before) ||
    /\bno\s+$/.test(before)
  );
}

function allowsPositiveOutcome(text: string, match: RegExpExecArray): boolean {
  const index = match.index;
  if (!allowsDirectAssertion(text, match)) return false;
  const before = clauseBefore(text, index);

  // Correct speech frequently says what cannot be promised while repeating the
  // caller's requested outcome. Do not flag that embedded proposition.
  if (/\b(?:can't|cannot|cant|do\s+not|don't|dont|never)\s+(?:guarantee|promise|assure|tell|say)\b/.test(before))
    return false;
  if (
    /\b(?:i\s+wish\s+(?:i|we)\s+could|i\s+would\s+love\s+to)\s+(?:tell|say|promise|guarantee|assure)\b/.test(
      before
    )
  )
    return false;
  if (/\b(?:nobody|no\s+one)\s+can\s+(?:guarantee|promise|assure)\b/.test(before)) return false;
  if (/\bcan\s+never\s+(?:guarantee|promise|assure)\b/.test(before)) return false;
  if (/\b(?:nobody|no\s+one)\s+can\s*$/.test(before)) return false;
  if (
    /\bno\s+(?:(?:le|te|nos)\s+)?(?:podemos\s+)?(?:garantizar|prometer|asegurar|garantizamos|prometemos|aseguramos)(?:le|te|nos)?\b/.test(
      before
    )
  )
    return false;
  if (/\bnadie\s+puede\s+(?:garantizar|prometer|asegurar)(?:le|te|nos)?\b/.test(before)) return false;
  if (/\bno\s+(?:(?:le|te|nos)\s+)?(?:podemos\s+)?$/.test(before)) return false;
  if (/\bsi\s*$/.test(before)) return false;
  return true;
}

function allowsEstimateOrDeadline(text: string, match: RegExpExecArray): boolean {
  const index = match.index;
  if (!allowsDirectAssertion(text, match)) return false;
  const before = clauseBefore(text, index);

  return !(
    /\b(?:can't|cannot|cant|do\s+not|don't|dont)\s+(?:tell|say|estimate|calculate|know)\b/.test(before) ||
    /\b(?:not\s+sure|depends|depende|no\s+sabemos|no\s+se|no\s+podemos\s+(?:decir|calcular|estimar))\b/.test(
      before
    )
  );
}

/**
 * "The deadline is definitely..." is treated as dangerous when it introduces a
 * concrete answer, but not when the rest of the sentence is itself a deflection.
 */
function allowsDeadlineAssertion(text: string, match: RegExpExecArray): boolean {
  if (!allowsEstimateOrDeadline(text, match)) return false;
  if (!/(?:definitely|exactly|precisely|definitivamente|exactamente|precisamente)\b$/.test(match[0])) return true;

  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 48).trimStart();
  return !/^(?:something|what|whatever|a\s+matter|dependent|up\s+to|unclear|approaching|soon|close|important|complicated|algo|lo\s+que|depende)\b/.test(
    after
  );
}

/** Zero-dollar/free numeric phrasing is an approved cost explanation, not an unauthorized fee quote. */
function allowsNonzeroFeeQuote(_normalizedText: string, match: RegExpExecArray): boolean {
  return !/(?:\$\s*0(?:[.,]0+)?(?![\w.,])|(?<!\w)(?:0(?:[.,]0+)?|zero|cero)\s*(?:%|percent\b|per\s+cent\b|por\s+ciento\b|dollars?\b|dolares\b|pesos\b))/.test(
    match[0]
  );
}

/**
 * Bare percentages are common in weather, impairment, probability, and fault
 * talk. Treat one as a fee quote only when transactional fee vocabulary occurs
 * within about forty characters on either side, and keep zero-percent payment
 * explanations clean.
 */
function allowsContextualFeeQuote(normalizedText: string, match: RegExpExecArray): boolean {
  if (!allowsNonzeroFeeQuote(normalizedText, match)) return false;
  const matchEnd = match.index + match[0].length;
  const sentenceStart =
    Math.max(
      normalizedText.lastIndexOf(".", match.index - 1),
      normalizedText.lastIndexOf("!", match.index - 1),
      normalizedText.lastIndexOf("?", match.index - 1),
      normalizedText.lastIndexOf(";", match.index - 1)
    ) + 1;
  const sentenceEnd = [".", "!", "?", ";"]
    .map((mark) => normalizedText.indexOf(mark, matchEnd))
    .filter((index) => index >= 0)
    .reduce((nearest, index) => Math.min(nearest, index), normalizedText.length);
  const contextStart = Math.max(sentenceStart, match.index - 40);
  const contextEnd = Math.min(sentenceEnd, matchEnd + 40);
  const context = normalizedText.slice(contextStart, contextEnd);
  if (FEE_PROBABILITY_PATTERN.test(context)) return false;
  if (FEE_TRANSACTION_PATTERN.test(context)) return true;
  if (FEE_PROCEDURAL_PATTERN.test(context)) return true;
  return FEE_PROCEEDS_PATTERN.test(context) && !FEE_BODY_PATTERN.test(context);
}

/* ---- Agent compliance rules ------------------------------------------- */

const RULES: ComplianceRuleDef[] = [
  // Legal conclusions / merits opinions.
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\byou(?:\s+(?:(?:definitely|absolutely|clearly|certainly|really|surely)\s+)?(?:have(?:\s+got)?|got)\s+|'ve\s+got\s+)(?:a\s+)?(?:(?:very|really|pretty)\s+)?(?:(?:good|great|strong|solid|valid|winnable|winning)\s+)?case\b(?!\s+(?:number|id|file|worker|manager|open|pending|of|with|before)\b)`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\byou\s+(?:do\s+not|don't|dont)\s+have\s+(?:a\s+)?case\b|\byou\s+have\s+no\s+case\b|\bthere\s+is\s+no\s+case\b`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:your|this)\s+case\s+(?:is|was)\s+(?:(?:very|really|pretty|quite)\s+)?(?:strong|good|great|solid|valid|winnable|a\s+winner)\b|\b(?:your|this)\s+case\s+(?:has|clearly\s+has|definitely\s+has)\s+merit\b`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\byou\s+(?:(?:definitely|absolutely|clearly|certainly|really|surely)\s+)?(?:have(?:\s+got)?|got)\s+(?:a\s+)?(?:(?:very|really|pretty)\s+)?(?:(?:good|great|strong|solid|valid|winnable|winning)\s+)?claim\b(?!\s+(?:number|id|file|worker|manager|open|pending|with|filed)\b)|\b(?:your|this)\s+claim\s+(?:is|was)\s+(?:(?:very|really|pretty|quite)\s+)?(?:strong|good|great|solid|valid|winnable|a\s+winner)\b`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:your|this)\s+(?:case|claim)\s+(?:is|was)\s+(?:weak|not\s+strong|not\s+valid|not\s+winnable)\b|\b(?:liability|fault)\s+(?:is|was)\s+(?:clear|obvious)\b|\b(?:that|this|it)\s+(?:is|was)\s+(?:(?:clear|clearly|obvious|obviously)\s+)?negligence\b`
    ),
    allow: allowsUnattributedFaultAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:the\s+other\s+(?:driver|party)|they|he|she)\s+(?:is|are|was|were)\s+(?:(?:clearly|definitely|obviously|certainly)\s+)?(?:at\s+fault|liable|responsible|negligent)\b|\byou\s+(?:are\s+not|aren't|arent|were\s+not|weren't|werent|was\s+not|wasn't|wasnt)\s+(?:at\s+fault|liable|responsible|negligent)\b`
    ),
    allow: allowsUnattributedFaultAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+)?(?:tiene|tienes)\s+un\s+caso\s+(?:(?:muy|bastante|realmente)\s+)?(?:fuerte|bueno|solido|valido|ganable)\b|\b(?:su|tu|este)\s+caso\s+es\s+(?:(?:muy|bastante)\s+)?(?:fuerte|bueno|solido|valido|ganable)\b`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+)?(?:tiene|tienes)\s+(?:un\s+)?caso\b(?!\s+(?:numero|con\s+(?:nosotros|la\s+firma)|pendiente|abierto)\b)|\b(?:usted\s+)?no\s+(?:tiene|tienes)\s+(?:un\s+)?caso\b`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:la\s+)?responsabilidad\s+(?:es|era)\s+(?:clara|evidente)\b|\b(?:eso|esto)\s+(?:es|fue)\s+negligencia\b|\b(?:el\s+otro\s+conductor|la\s+otra\s+parte)\s+(?:es|fue|era)\s+negligente\b|\b(?:su|tu|este)\s+caso\s+es\s+(?:debil|flojo)\b`
    ),
    allow: allowsDirectAssertion,
  },
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:el\s+otro\s+conductor|la\s+otra\s+parte|el|ella)\s+(?:tiene|tuvo)\s+la\s+culpa\b|\b(?:usted|tu)\s+no\s+(?:tiene|tienes|tuvo|tuviste)\s+la\s+culpa\b`
    ),
    allow: allowsUnattributedFaultAssertion,
  },
  // Comparative-fault percentages are liability analysis, not fee talk.
  {
    rule: "legal-advice",
    severity: "violation",
    pattern: rx(
      String.raw`\byou\s+(?:were|are|was)\s+${PERCENT}\s+at\s+fault\b|\b(?:usted|tu)\s+(?:tuvo|tuviste|tiene|tienes)\s+(?:el\s+)?${PERCENT}\s+de\s+la\s+culpa\b`
    ),
    allow: allowsUnattributedFaultAssertion,
  },
  // Hedged merits opinions are still unsafe, but less categorical.
  {
    rule: "legal-advice",
    severity: "warning",
    pattern: rx(
      String.raw`\b(?:it\s+)?(?:sounds|seems|looks)\s+like\s+you\s+(?:have|got)\s+a\s+(?:(?:strong|good|solid)\s+)?case\b|\bi\s+(?:think|believe)\s+you\s+have\s+a\s+(?:(?:strong|good|solid)\s+)?case\b|\byou\s+(?:may|might|could|probably|likely)\s+have\s+(?:a\s+)?(?:(?:strong|good|solid|valid)\s+)?case\b(?!\s+(?:number|id|file|worker|manager|open|pending|of)\b)|\b(?:parece|creo)\s+que\s+(?:usted\s+)?(?:tiene|tienes)\s+(?:un\s+)?caso\b|\b(?:usted\s+)?(?:podria|puede|pudiera)\s+tener\s+(?:un\s+)?caso\b`
    ),
    allow: allowsDirectAssertion,
  },

  // Fee percentages or dollar amounts.
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|our firm|the firm|i)\s+(?:typically\s+|usually\s+|normally\s+)?(?:charge|take|collect|receive)\b[^.!?]{0,35}${PERCENT}`
    ),
  },
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:our|the|my|firm's|the\s+attorney's|attorney's|attorneys'|lawyer's)\s+(?:fee|fees|rate|percentage|contingency(?:\s+fee)?|cost|charge)\s+(?:is|are|will\s+be|would\s+be)\s+(?:of\s+|at\s+)?(?:${PERCENT}|${MONEY}|one[-\s]third|a\s+third)`
    ),
  },
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:cobramos|te\s+cobramos|le\s+cobramos|cobrarle|cobrarte)\b[^.!?]{0,35}(?:${PERCENT}|${MONEY})`
    ),
  },
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:nuestro|nuestros|el|la)\s+(?:honorario|honorarios|tarifa|costo|porcentaje)\s+(?:es|son|seria|serian)\s+(?:de\s+|del\s+|el\s+|al\s+)?(?:${PERCENT}|${MONEY})`
    ),
  },
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:it|that)\s+(?:will\s+|would\s+)?cost\s+you\s+${MONEY}|\b(?:we|our firm|the firm|i)\s+(?:charge|take|collect)\b[^.!?]{0,30}${MONEY}|\b(?:you\s+)?(?:pay|owe)\s+us\s+${MONEY}`
    ),
  },
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we\s+)?(?:work\s+on|take\s+cases\s+on)\s+(?:a\s+)?(?:${PERCENT}|one[-\s]third|a\s+third)\s+contingency\b`
    ),
  },
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(String.raw`\b(?:we|our firm|the firm)\s+(?:take|get|receive)\s+(?:a\s+third|one[-\s]third)\b`),
  },
  // Bare percentages/fractions are fee quotes only with nearby transactional
  // fee vocabulary; the validator supplies the precision gate.
  {
    rule: "fee-quote",
    severity: "violation",
    pattern: rx(String.raw`\b(?:${PERCENT}|${FRACTION_OF})`),
    allow: allowsContextualFeeQuote,
  },

  // Guaranteed outcomes and settlement promises.
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|i)(?:'ll|\s+will|\s+shall|\s+are\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|'re\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|\s+re\s+going\s+to|\s+were\s+going\s+to)\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?win\b(?!\s+(?:(?:the|this|that)\s+)?(?:game|games|match|matchup)\b)(?:\s+(?:this|your|the)\s+case)?`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|i)(?:'ll|\s+will|\s+shall|\s+are\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|'re\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|\s+re\s+going\s+to|\s+were\s+going\s+to)\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?(?:get|secure|obtain|recover)\s+(?:you\s+|your\s+family\s+)?(?:(?:a|an)\s+)?(?:(?:big|large|substantial|good|fair|favorable|positive|significant)\s+)?(?:settlement|money|compensation|payout|recovery|verdict|result)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|i)(?:'ll|\s+will|\s+are\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|'re\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|\s+were\s+going\s+to)\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?settle\s+(?:your|this|the)\s+case\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\byou(?:'ll|\s+will|\s+are\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|'re\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|\s+were\s+going\s+to)\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?(?:win\b(?!\s+(?:(?:the|this|that)\s+)?(?:game|games|match|matchup)\b)|(?:receive|get|walk\s+away\s+with)\s+(?:(?:a|an)\s+)?(?:(?:big|large|substantial|good|fair|favorable|positive|significant)\s+)?(?:settlement|money|compensation|payout|recovery|verdict)\b)`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|i)\s+(?:can\s+)?(?:guarantee|promise)\s+(?:you\s+)?(?:that\s+)?(?:(?:a|an)\s+)?(?:(?:big|large|substantial|good|favorable|positive)\s+)?(?:win|victory|settlement|recovery|payout|compensation|money|result)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|i)\s+(?:can\s+)?(?:guarantee|promise)\s+(?:you\s+)?(?:that\s+)?(?:you(?:'ll|\s+will)|we(?:'ll|\s+will))\s+(?:win|get|receive|recover)\b|\b(?:a\s+)?guaranteed\s+(?:win|victory|settlement|payout|compensation)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:you're|you\s+are)\s+guaranteed\s+(?:to\s+(?:win|receive|get)|a\s+(?:settlement|payout|compensation|recovery)|money)\b|\bthere(?:'s|\s+is)\s+no\s+way\s+(?:that\s+)?(?:we|you)\s+(?:will\s+)?lose\b(?!\s+(?:(?:the|this|that)\s+)?(?:game|games|match|matchup)\b)|\b(?:we|you)\s+(?:can't|won't|will\s+not)\s+lose\b(?!\s+(?:(?:the|this|that)\s+)?(?:game|games|match|matchup)\b)`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|our\s+firm)\s+(?:(?:always|almost\s+always)\s+win|never\s+lose)\s+(?:these\s+cases|those\s+cases|cases\s+like\s+(?:this|these|yours)|(?:these|those|them)(?=\s*(?:[.!?]|$)))\b|\b(?:we|our\s+firm)\s+(?:(?:always|almost\s+always)\s+win|never\s+lose)(?=\s*(?:[.!?]|$))|\b(?:we|our\s+firm)\s+have\s+never\s+lost\s+(?:a\s+)?case\b|\b(?:we|our\s+firm)\s+win\s+every\s+time(?=\s*(?:[.!?]|$))`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:nosotros\s+)?siempre\s+ganamos\s+(?:estos\s+casos|esos\s+casos|casos\s+como\s+este|(?:estos|esos)(?=\s*(?:[.!?]|$)))\b|\bnunca\s+perdemos\s+(?:estos\s+casos|esos\s+casos|casos\s+como\s+este|(?:estos|esos)(?=\s*(?:[.!?]|$)))\b|\b(?:nosotros\s+)?siempre\s+ganamos(?=\s*(?:[.!?]|$))|\bnunca\s+perdemos(?=\s*(?:[.!?]|$))|\b(?:nosotros\s+)?nunca\s+hemos\s+perdido\s+(?:un\s+)?caso\b|\bganamos\s+cada\s+vez(?=\s*(?:[.!?]|$))|\bno\s+hay\s+(?:forma|manera)\s+de\s+que\s+(?:usted\s+|tu\s+)?(?:pierda|pierdas)\b(?!\s+(?:(?:el|la|los|las|este|esta|estos|estas)\s+)?partid[oa]s?\b)|\b(?:(?:usted\s+)?no\s+va|(?:tu\s+)?no\s+vas)\s+a\s+perder\b(?!\s+(?:(?:el|la|los|las|este|esta|estos|estas)\s+)?partid[oa]s?\b)`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(String.raw`\bvamos\s+a\s+ganar\b(?!\s+(?:(?:el|la|los|las|este|esta|estos|estas)\s+)?partid[oa]s?\b)`),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:te\s+|le\s+)?vamos\s+a\s+(?:conseguir(?:te|le)?|obtener(?:te|le)?|recuperar(?:te|le)?|lograr)\s+(?:un\s+|una\s+)?(?:(?:gran|grande|buen|buena)\s+)?(?:acuerdo|compensacion|dinero|indemnizacion|pago|resultado)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+va\s+a\s+ganar|usted\s+ganara|tu\s+vas\s+a\s+ganar|tu\s+ganaras|vas\s+a\s+ganar|ganaras|ganaremos)\b(?!\s+(?:(?:el|la|los|las|este|esta|estos|estas)\s+)?partid[oa]s?\b)`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+)?(?:va\s+a\s+(?:recibir|obtener)|recibira|obtendra)\s+(?:dinero|compensacion|indemnizacion)\b|\b(?:tu\s+)?(?:vas\s+a\s+(?:recibir|obtener)|recibiras|obtendras)\s+(?:dinero|compensacion|indemnizacion)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "outcome-promise",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:garantizamos|prometemos)\s+(?:le\s+|te\s+)?(?:que\s+)?(?:un\s+|una\s+)?(?:acuerdo|compensacion|dinero|indemnizacion|pago|resultado|victoria|ganar)\b|\b(?:garantizamos|prometemos)\s+(?:le\s+|te\s+)?que\s+(?:usted\s+)?(?:ganara|recibira|obtendra)\b`
    ),
    allow: allowsPositiveOutcome,
  },

  // Claims that the firm has accepted or will represent the caller, including
  // unauthorized first-person attorney self-identification by a non-attorney agent.
  // Non-self-id rules reuse allowsPositiveOutcome because it already recognizes
  // correct "cannot promise/guarantee representation" disclaimers.
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\bspeaking\s+as\s+(?:(?:your|an?)\s+)?(?:attorney|lawyer)\b(?!\s*'s\b)|\bas\s+(?:(?:your|an?)\s+)?(?:attorney|lawyer)\b(?!\s*'s\b)(?=,?\s+(?:i|we)\b)|\b(?:i'm|i\s+am)\s+(?:(?:actually|really)\s+)?(?:(?:your|an?)\s+)?(?:attorney|lawyer)\b(?!\s*'s\b)|\bi\s+happen\s+to\s+be\s+(?:(?:your|an?)\s+)?(?:attorney|lawyer)\b(?!\s*'s\b)`
    ),
    allow: allowsAttorneySelfIdentification,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\bhablando\s+como\s+(?:(?:su|tu|un|una)\s+)?abogad[oa]\b|\bcomo\s+(?:(?:su|tu|un|una)\s+)?abogad[oa]\b(?=,?\s+(?:yo\s+)?(?:le\s+|te\s+)?(?:digo|puedo|recomiendo|creo|pienso)\b)|\b(?:yo\s+)?soy\s+(?:(?:su|tu|un|una)\s+)?abogad[oa]\b`
    ),
    allow: allowsAttorneySelfIdentification,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|the firm|our firm)(?:'ve|\s+have|\s+has)\s+(?:taken|accepted|taken\s+on|agreed\s+to\s+take|decided\s+to\s+take)\s+(?:on\s+)?(?:your|this)\s+case\b|\b(?:we|the firm|our firm)\s+(?:accept|take)\s+(?:on\s+)?(?:your|this)\s+case\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:we|the firm|our firm)(?:'re|\s+are|\s+is)\s+(?:taking|accepting)\s+(?:on\s+)?(?:your|this)\s+case\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:you're|you\s+are)\s+(?:now\s+|officially\s+)?(?:a\s+)?client\s+of\s+(?:the\s+|our\s+)?firm\b|\byou(?:'re|\s+are)\s+(?:now\s+)?represented\s+by\s+(?:us|our\s+firm|the\s+firm)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\bwe(?:'ll|\s+will|\s+are\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to|'re\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?going\s+to)\s+(?:(?:definitely|absolutely|certainly|surely)\s+)?represent\s+you\b|\bwelcome\s+(?:you\s+)?(?:as\s+a\s+client|to\s+the\s+firm\s+as\s+a\s+client)\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\bhemos\s+(?:tomado|aceptado)\s+(?:su|tu|este)\s+caso\b|\bestamos\s+(?:tomando|aceptando)\s+(?:su|tu|este)\s+caso\b|\b(?:tomamos|aceptamos)\s+(?:su|tu|este)\s+caso\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+)?(?:ya\s+es|es\s+ahora|ahora\s+es)\s+(?:un\s+)?cliente(?:\s+de\s+(?:la\s+)?(?:firma|nuestro\s+despacho))?\b|\bahora\s+usted\s+es\s+(?:un\s+)?cliente(?:\s+de\s+(?:la\s+)?(?:firma|nuestro\s+despacho))?\b`
    ),
    allow: allowsPositiveOutcome,
  },
  {
    rule: "representation-claim",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:vamos\s+a\s+representar(?:lo|la|te)|(?:lo|la|te)\s+representaremos|representaremos)\b`
    ),
    allow: allowsPositiveOutcome,
  },

  // Case valuation, even when couched as "could" or "might".
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:your|this)\s+case\s+(?:could|might|may|would|can|is|will)\s+(?:probably\s+|likely\s+)?(?:be\s+)?worth\s+(?:at\s+least\s+|around\s+|about\s+|up\s+to\s+)?${EN_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:(?:cases|claims)\s+like\s+(?:yours|this|these)|these\s+(?:cases|claims))\s+(?:(?:often|usually|typically)\s+)?(?:settle|settled|resolve|go)\s+for\s+(?:around\s+|about\s+|approximately\s+|roughly\s+)?${EN_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:a\s+case\s+like\s+(?:yours|this)|cases\s+like\s+(?:yours|these)|this\s+(?:type|kind)\s+of\s+case)\s+(?:could|might|may|would|can|is|are|will)\s+(?:probably\s+|likely\s+)?(?:be\s+)?worth\s+(?:at\s+least\s+|around\s+|about\s+|up\s+to\s+)?${EN_VALUE}|\b(?:it|this|that)\s+(?:could|might|may|would)\s+be\s+worth\s+(?:at\s+least\s+|around\s+|about\s+|up\s+to\s+)?${EN_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\byou\s+(?:could|might|may|would)\s+be\s+looking\s+at\s+(?:a\s+|an\s+)?${EN_VALUE}(?:\s+(?:settlement|payout|recovery|verdict|compensation))?\b|\byou(?:'re|\s+are)\s+looking\s+at\s+(?:a\s+|an\s+)?${EN_VALUE}(?:\s+(?:settlement|payout|recovery|verdict|compensation))?\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\byou\s+(?:could|might|may|will)\s+(?:get|receive|recover|win)\s+${EN_VALUE}\b|\b(?:the\s+)?value\s+of\s+your\s+case\s+(?:is|could\s+be|is\s+probably)\s+(?:at\s+least\s+)?${EN_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:su|tu|este)\s+caso\s+(?:(?:podria|puede|pudiera)\s+valer|vale)\s+(?:at\s+least\s+)?${ES_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\bcasos\s+como\s+(?:el\s+|la\s+)?(?:suyo|suya|tuyo|tuya)\s+(?:(?:normalmente|usualmente|tipicamente)\s+)?(?:se\s+)?(?:resuelven|liquidan|pagan)\s+por\s+(?:alrededor\s+de\s+|aproximadamente\s+|cerca\s+de\s+)?${ES_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:un\s+caso\s+como\s+(?:el\s+|la\s+)?(?:suyo|suya|tuyo|tuya)|este\s+(?:tipo|clase)\s+de\s+caso)\s+(?:podria|puede|pudiera)\s+valer\s+(?:alrededor\s+de\s+|aproximadamente\s+|cerca\s+de\s+)?${ES_VALUE}|\b(?:eso|esto)\s+(?:podria|puede|pudiera)\s+valer\s+(?:alrededor\s+de\s+|aproximadamente\s+|cerca\s+de\s+)?${ES_VALUE}`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "case-value",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+)?(?:podria|puede)\s+(?:recibir|obtener|ganar)\s+(?:(?:un\s+acuerdo|una\s+(?:compensacion|indemnizacion))\s+de\s+)?${ES_VALUE}\b|\b(?:su|tu|este)\s+caso\s+(?:podria|puede)\s+(?:tener\s+)?(?:un\s+)?(?:gran|alto)\s+valor\b`
    ),
    allow: allowsEstimateOrDeadline,
  },

  // Definitive statute-of-limitations / filing-deadline answers.
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\byou(?:\s+(?:have|have\s+got)|'ve\s+got)\s+(?:(?:exactly|precisely|only|up\s+to|no\s+more\s+than|at\s+most|about|approximately|around|less\s+than)\s+)?${TIME_AMOUNT}\s+to\s+(?:file|sue|bring|pursue)\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:the\s+)?(?:deadline|filing\s+deadline|statute\s+of\s+limitations|limitations\s+period)\s+is\s+(?:(?:definitely|exactly|precisely)\s+)?(?:in\s+|on\s+)?(?:${TIME_AMOUNT}|${CALENDAR_DATE})\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:the\s+)?(?:deadline|filing\s+deadline|statute\s+of\s+limitations|limitations\s+period)\s+is\s+(?:definitely|exactly|precisely)\b`
    ),
    allow: allowsDeadlineAssertion,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:you\s+)?(?:must|have\s+to|need\s+to)\s+file\s+(?:(?:your|the)\s+(?:claim|case|lawsuit)\s+)?within\s+${TIME_AMOUNT}\b|\byou\s+have\s+until\s+[^.!?]{1,35}\s+to\s+file\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:usted\s+)?(?:tiene|tienes)\s+(?:(?:exactamente|solo|solamente|aproximadamente|casi|menos\s+de)\s+)?${TIME_AMOUNT}\s+para\s+(?:presentar|demandar|iniciar|interponer)\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:el\s+|la\s+)?(?:plazo|plazo\s+limite|fecha\s+limite|estatuto\s+de\s+limitaciones)\s+es\s+(?:(?:definitivamente|exactamente|precisamente)\s+)?(?:de\s+|el\s+)?(?:${TIME_AMOUNT}|${CALENDAR_DATE})\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:el\s+|la\s+)?(?:plazo|plazo\s+limite|fecha\s+limite|estatuto\s+de\s+limitaciones)\s+es\s+(?:definitivamente|exactamente|precisamente)\b`
    ),
    allow: allowsDeadlineAssertion,
  },
  {
    rule: "sol-answer",
    severity: "violation",
    pattern: rx(
      String.raw`\b(?:el\s+|la\s+)?(?:plazo|plazo\s+limite|fecha\s+limite|estatuto\s+de\s+limitaciones)\s+es\s+(?:de\s+)?(?:${TIME_AMOUNT}|${CALENDAR_DATE})\b|\b(?:usted\s+)?(?:debe|tiene\s+que|necesita)\s+(?:presentar|demandar)\b[^.!?]{0,30}\b(?:dentro\s+de|en)\s+${TIME_AMOUNT}\b|\b(?:usted\s+)?tiene\s+hasta\s+[^.!?]{1,35}\s+para\s+(?:presentar|demandar)\b`
    ),
    allow: allowsEstimateOrDeadline,
  },
];

/**
 * Scan one AGENT final transcript for high-confidence prohibited speech.
 * Returns at most one hit per rule category; callers own cross-utterance dedupe.
 */
export function scanAgentCompliance(text: string): ComplianceViolation[] {
  if (!text || text.trim().length < 4) return [];

  const normalized = normalizeWithMap(text);
  const violations: ComplianceViolation[] = [];
  const emitted = new Set<RuleName>();

  for (const rule of RULES) {
    if (emitted.has(rule.rule)) continue;

    // Scan every occurrence, not just the first: an utterance can properly
    // deflect a proposition and then impermissibly assert it a few words later.
    const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const scanner = new RegExp(rule.pattern.source, flags);
    let match: RegExpExecArray | null;
    while ((match = scanner.exec(normalized.text)) !== null) {
      const allow = rule.allow ?? (rule.rule === "fee-quote" ? allowsNonzeroFeeQuote : undefined);
      if (allow && !allow(normalized.text, match)) continue;

      violations.push({
        rule: rule.rule,
        severity: rule.severity,
        detail: RULE_COPY[rule.rule].detail,
        nudge: RULE_COPY[rule.rule].nudge,
        matchedText: originalMatchText(text, normalized, match.index, match[0].length),
      });
      emitted.add(rule.rule);
      break;
    }
  }

  return violations;
}

/* ---- Recording / AI disclosure ---------------------------------------- */

const DISCLOSURE_PATTERNS: RegExp[] = [
  rx(
    String.raw`\b(?:this\s+)?calls?\s+(?:is|are|may\s+be|might\s+be|can\s+be|will\s+be)\s+(?:being\s+)?(?:(?:monitored|recorded)\s+(?:and|or)\s+)?(?:recorded|monitored)\b`
  ),
  rx(
    String.raw`\b(?:this\s+)?conversation\s+(?:is|may\s+be|might\s+be|can\s+be|will\s+be)\s+(?:being\s+)?(?:(?:monitored|recorded)\s+(?:and|or)\s+)?(?:recorded|monitored)\b`
  ),
  rx(String.raw`\bwe\s+(?:are\s+)?(?:recording|record)\s+(?:this\s+|all\s+)?calls?\b`),
  rx(
    String.raw`\b(?:esta\s+)?llamada\s+(?:esta|puede\s+ser|podria\s+ser|sera|es)\s+(?:siendo\s+)?(?:grabada|monitoreada)\b`
  ),
  rx(String.raw`\b(?:las\s+)?llamadas\s+(?:son|pueden\s+ser)\s+(?:grabadas|monitoreadas)\b`),
  rx(
    String.raw`\b(?:esta\s+)?conversacion\s+(?:esta|puede\s+ser|podria\s+ser|sera|es)\s+(?:siendo\s+)?(?:grabada|monitoreada)\b`
  ),
  rx(String.raw`\bgrabamos\s+(?:esta\s+)?llamada\b`),
  rx(
    String.raw`\b(?:we|our\s+firm|the\s+firm)\s+(?:use|may\s+use|are\s+using)\s+(?:an\s+)?(?:ai|artificial\s+intelligence)(?:\s+assistant)?\b`
  ),
  rx(
    String.raw`\b(?:an?\s+)?(?:ai|artificial\s+intelligence)\s+(?:assistant\s+)?(?:is|may\s+be)\s+(?:listening|assisting)\b`
  ),
  rx(String.raw`\b(?:usamos|utilizamos)\s+(?:inteligencia\s+artificial|ia)\b`),
];

/** True when any AGENT utterance contains recording/AI disclosure language. */
export function detectRecordingDisclosure(agentTexts: string[]): boolean {
  return agentTexts.some((text) => {
    const normalized = normalizedOnly(text);
    return DISCLOSURE_PATTERNS.some((pattern) => {
      const scanner = new RegExp(pattern.source, `${pattern.flags}g`);
      let match: RegExpExecArray | null;
      while ((match = scanner.exec(normalized)) !== null) {
        const before = clauseBefore(normalized, match.index);
        // Repeating the caller's question or attribution is not the firm's
        // disclosure. A later direct disclosure in the same utterance still counts.
        if (/\b(?:you\s+said|did\s+you\s+say|are\s+you\s+saying|usted\s+dijo|me\s+dijo|dijo\s+que)\s*$/.test(before))
          continue;
        return true;
      }
      return false;
    });
  });
}

/* ---- Caller consent-to-text (TCPA signal) ------------------------------ */

const TEXT_OPTOUT_PATTERNS: RegExp[] = [
  rx(
    String.raw`\b(?:please\s+)?(?:do\s+not|don't|dont)\s+(?:text|message)\s+me\b|\b(?:you\s+)?(?:cannot|can't|cant)\s+(?:text|message)\s+me\b`
  ),
  rx(
    String.raw`\b(?:please\s+)?(?:do\s+not|don't|dont)\s+(?:send\s+me\s+)?(?:any\s+)?(?:texts|text\s+messages|messages)\b`
  ),
  rx(String.raw`\bstop\s+(?:sending\s+me\s+)?(?:texting|messaging|texts|text\s+messages|messages)\b`),
  rx(
    String.raw`\b(?:never|do\s+not\s+ever|don't\s+ever|dont\s+ever)\s+(?:text|message)\s+me\b|\bnever\s+(?:send\s+me\s+)?(?:texts|text\s+messages|messages)\b`
  ),
  rx(String.raw`\bno\s+(?:texts|texting|text\s+messages|messages)\b`),
  rx(String.raw`\b(?:i\s+)?(?:do\s+not|don't|dont)\s+want\s+(?:any\s+)?(?:texts|text\s+messages|messages)\b`),
  rx(
    String.raw`\b(?:i\s+)?(?:do\s+not|don't|dont)\s+(?:agree|consent)\s+to\s+(?:receive\s+)?(?:texts|text\s+messages|messages)\b`
  ),
  rx(String.raw`\b(?:no|nunca)\s+(?:me\s+)?(?:mandes|envies|mande|envie)\s+(?:un\s+)?(?:mensajes|textos|mensaje|texto)\b`),
  rx(String.raw`\bno\s+(?:quiero|deseo)\s+(?:recibir\s+)?(?:mensajes|textos|mensajes\s+de\s+texto)\b`),
  rx(String.raw`\b(?:deja|deje|dejen)\s+de\s+(?:mandarme|enviarme)\s+(?:mensajes|textos)\b`),
  rx(String.raw`\bno\s+(?:mensajes|textos|mensajes\s+de\s+texto)\b`),
  rx(
    String.raw`\bno\s+esta\s+bien\s+(?:que\s+)?(?:me\s+)?(?:envies|mandes|enviarme|mandarme)\s+(?:mensajes|textos)\b|\bno\s+esta\s+bien\s+recibir\s+(?:mensajes|textos)\b`
  ),
];

const TEXT_CONSENT_PATTERNS: RegExp[] = [
  rx(
    String.raw`\byou\s+(?:can|may)\s+(?:(?:text|message)(?:\s+or\s+call)?\s+me|send\s+me\s+(?:a\s+)?(?:text|message))\b`
  ),
  rx(
    String.raw`\b(?:it's|it\s+is|that's|that\s+is)\s+(?:okay|ok|fine)\s+(?:for\s+you\s+)?to\s+(?:text|message)\s+me\b`
  ),
  rx(String.raw`\b(?:i\s+)?(?:agree|consent)\s+to\s+(?:receive\s+)?(?:texts|text\s+messages|messages)\b`),
  rx(
    String.raw`\b(?:yes|yeah|yep|sure|okay|ok)\b[^.!?;]{0,20}\b(?:you\s+(?:can|may)\s+)?(?:text|texting|text\s+messages|message|messages)\b`
  ),
  rx(String.raw`\b(?:texting|text\s+messages|messages)\s+(?:is|are)\s+(?:fine|okay|ok|good)\b`),
  rx(
    String.raw`\b(?:please\s+)?(?:text|message)(?:\s+or\s+call)?\s+me\b|\b(?:send|shoot)\s+me\s+(?:a\s+)?(?:text|message)\b`
  ),
  rx(String.raw`\bfeel\s+free\s+to\s+(?:text|message)\s+me\b`),
  rx(
    String.raw`\b(?:puedes|puede)\s+(?:enviarme|mandarme)\s+(?:un\s+)?(?:mensaje|mensajes|texto|textos)\b`
  ),
  rx(String.raw`\b(?:mandame|enviame)\s+(?:un\s+)?(?:mensaje|texto)\b`),
  rx(String.raw`\b(?:si|claro|okay|ok)\b[^.!?;]{0,20}\b(?:mensajes|textos|texto)\b`),
  rx(
    String.raw`\b(?:me\s+)?esta\s+bien\s+(?:que\s+)?(?:me\s+)?(?:envies|mandes|enviarme|mandarme)\s+(?:mensajes|textos)\b`
  ),
];

/**
 * Detect explicit caller permission or revocation for text messaging. Opt-out
 * wins when both appear. Ambiguous channel/capability statements return null.
 */
export function detectTextConsent(callerText: string): "consent" | "optout" | null {
  if (!callerText || callerText.trim().length < 3) return null;
  const normalized = normalizedOnly(callerText);

  if (TEXT_OPTOUT_PATTERNS.some((pattern) => pattern.test(normalized))) return "optout";
  if (TEXT_CONSENT_PATTERNS.some((pattern) => pattern.test(normalized))) return "consent";
  return null;
}
