import type { CallFlag } from "./ai";

/**
 * Fast-path critical-flag detection: deterministic pattern scan over caller
 * final transcripts, firing in milliseconds instead of waiting for the next
 * LLM extraction pass (which runs every ~12s). High precision by design —
 * patterns are deliberately specific; the LLM pass remains the recall backstop
 * and catches the nuanced phrasings a beat later.
 *
 * Bilingual EN/ES — Las Vegas intake is heavily code-switched.
 */

interface FastFlagRule {
  /** Dedupe category — matches score.ts flagKey semantics where overlapping. */
  category: string;
  label: string;
  severity: "alert" | "info";
  pattern: RegExp;
}

const RULES: FastFlagRule[] = [
  // --- Alerts: need attention NOW ---
  {
    category: "medical-emergency",
    label: "Possible medical emergency / severe injury",
    severity: "alert",
    pattern:
      /\b(bleeding (badly|a lot|heavily)|unconscious|can't breathe|cannot breathe|not breathing|overdose|suicid|kill myself|sangrando|inconsciente|no puedo respirar|desmayad[oa])\b/i,
  },
  {
    category: "attorney",
    label: "Caller already represented by another firm",
    severity: "alert",
    pattern:
      /\b(already (have|got|hired|retained|signed) (a|an|another|with)?\s*(lawyer|attorney)|my (current|other) (lawyer|attorney)|another (law )?firm|ya tengo (un )?abogado|ya tengo abogada|otro abogado|otra firma)\b/i,
  },
  {
    category: "minor",
    label: "Minor involved in the incident",
    severity: "alert",
    pattern:
      /\b(my|the|her|his) (\d{1,2}[- ]year[- ]old|minor|child|kid|baby|toddler|infant)\b|\b(child|kid|children|baby) (was|were) (in the car|injured|hurt|involved)\b|\bmi (hij[oa]|niñ[oa]|beb[ée])\b|\bmenor de edad\b/i,
  },
  {
    category: "do-not-contact",
    label: "Caller asked not to be contacted",
    severity: "alert",
    pattern:
      /\b(stop (calling|contacting) (me|us)|do not (call|contact) me|don't (call|contact) me|take me off|remove me)\b|\b(no me llame|deje de llamar|no me contacten)\b/i,
  },
  {
    category: "recording",
    label: "Caller mentioned recording the call",
    severity: "alert",
    pattern:
      /\b(i am recording|i'm recording|i record this|recording this (call|conversation))\b|\b(estoy grabando|grabo esta llamada)\b/i,
  },
  {
    category: "complaint",
    label: "Caller upset with the firm",
    severity: "alert",
    pattern:
      /\b(complaint|sue you|report you|bar association|terrible service|worst firm)\b|\b(queja|demandar|colegio de abogados)\b/i,
  },

  // --- Info: context worth surfacing ---
  {
    category: "hit-and-run",
    label: "Hit-and-run mentioned",
    severity: "info",
    pattern:
      /\b(hit[- ]and[- ]run|they (took off|fled|drove off|left the scene)|driver (took off|fled|left))\b|\b(se dio a la fuga|huy[óo]|fuga)\b/i,
  },
  {
    category: "insurance",
    label: "Uninsured / no insurance in play",
    severity: "info",
    pattern:
      /\b(no insurance|uninsured|didn't have insurance|don't have insurance|lapsed)\b|\b(sin seguro|no ten[ií]a seguro|no tiene seguro)\b/i,
  },
  {
    category: "recorded-statement",
    label: "Caller already gave a recorded statement",
    severity: "info",
    pattern:
      /\b(gave|give|already gave|made) (a |them |the )?(recorded|recorded[- ]statement|statement to (the )?(insurance|adjuster))\b|\b(declaraci[óo]n grabada)\b/i,
  },
  {
    category: "partial-fault",
    label: "Caller admits possible partial fault",
    severity: "info",
    pattern:
      /\b(maybe (it was|i was) (partly |partially )?(my fault|at fault)|i (might|may) (be|have been) (partly )?(at fault)|partly my fault|my fault (a little|too))\b|\b(en parte mi culpa|fue mi culpa)\b/i,
  },
];

export interface FastFlagHit {
  flag: CallFlag;
  category: string;
}

/**
 * Scan one caller final for high-precision critical signals.
 * Returns at most one hit per category per call — callers manage the dedupe
 * (same category in emittedFlags = already shown).
 */
export function scanFastFlags(text: string): FastFlagHit[] {
  if (!text || text.length < 6) return [];
  const hits: FastFlagHit[] = [];
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      hits.push({
        category: rule.category,
        flag: { label: rule.label, severity: rule.severity },
      });
    }
  }
  return hits;
}
