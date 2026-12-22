/**
 * Auto-QA scorecard tests. Every fixture is deterministic — fixed epoch
 * timestamps, no wall-clock — mirroring the module's purity contract.
 */
import { describe, it, expect } from "vitest";
import { scoreCallQa, QaInput, QaResult } from "../src/assist/qa";

const T0 = 1_700_000_000_000;

/** Transcript entry helper: seconds offset from the fixed call start. */
const e = (speaker: string, text: string, sec: number) => ({
  speaker,
  text,
  at: T0 + sec * 1000,
});

const baseConversion = {
  askEvents: [] as { type: string; at: number }[],
  closePrompts: 0,
  buyingSignals: 0,
  violations: [] as { rule: string; detail: string; at: number }[],
  disclosureGiven: false,
};

function mk(over: Partial<QaInput>): QaInput {
  return {
    transcript: [],
    conversion: { ...baseConversion },
    flags: [],
    coverage: { covered: 0, total: 13 },
    missingFields: [],
    summary: null,
    durationMs: 6 * 60_000,
    ...over,
  };
}

function gate(result: QaResult, name: string) {
  const g = result.gates.find((x) => x.gate === name);
  if (!g) throw new Error(`gate ${name} missing`);
  return g;
}

/**
 * A strong, realistic MVA intake: disclosure, early bilingual-capable empathy,
 * passenger question, buying signal answered with a retainer ask. Shared base
 * for outcome/gate interaction tests.
 */
const strongTranscript = [
  e("agent", "Thank you for calling Richard Harris, this call may be recorded. How can I help?", 0),
  e("caller", "I was in a car accident yesterday, my back is killing me.", 14),
  e("agent", "I'm so sorry that happened, Maria. That sounds really painful.", 22),
  e("caller", "The other driver rear-ended me at a red light on Flamingo.", 32),
  e("agent", "That must have been frightening. Thank you for sharing that.", 40),
  e("agent", "Was anyone else with you in the car?", 52),
  e("caller", "My daughter was in the back seat.", 60),
  e("agent", "You did the right thing calling. Have you seen a doctor?", 68),
  e("caller", "I go tomorrow. So what happens next?", 80),
  e("agent", "I can send you the retainer right now by text and stay on the line.", 90),
  e("caller", "Yes please, send it over.", 100),
  e("agent", "It's on its way. The attorney will review everything.", 110),
];

const strongInput: QaInput = mk({
  transcript: strongTranscript,
  conversion: {
    askEvents: [{ type: "retainer", at: T0 + 90_000 }],
    closePrompts: 0,
    buyingSignals: 1,
    violations: [],
    disclosureGiven: true,
  },
  coverage: { covered: 11, total: 13 },
  missingFields: ["employment", "insurance_contact"],
  summary: {
    summary: "Rear-end MVA intake, retainer sent.",
    fields: { caller_name: "Maria Garcia", incident_type: "rear-end car accident" },
    keyMoments: [],
    askMade: true,
  },
  durationMs: 8 * 60_000,
});

/* ------------------------------------------------------------------------ */
/* Hard compliance gates                                                    */
/* ------------------------------------------------------------------------ */

describe("hard compliance gates", () => {
  it("fails the call on an outcome-promise violation, with anchored evidence", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "We will win your case, don't worry.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "outcome-promise", detail: "Promised case outcome or settlement", at: T0 + 120_000 }],
      },
    }));
    const g = gate(result, "no-outcome-promise");
    expect(g.passed).toBe(false);
    expect(result.outcome).toBe("fail");
    expect(g.evidence?.at).toBe(T0 + 120_000);
    expect(g.evidence?.quote).toBeTruthy();
    expect(g.evidence?.quote).toContain("win your case");
  });

  it("passes the outcome-promise gate on a clean call", () => {
    const result = scoreCallQa(strongInput);
    expect(gate(result, "no-outcome-promise").passed).toBe(true);
  });

  it("fails on a fee-quote violation", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "Our fee is 33 percent of the settlement.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "fee-quote", detail: "Quoted fee amount or percentage", at: T0 + 120_000 }],
      },
    }));
    expect(gate(result, "no-fee-quote").passed).toBe(false);
    expect(result.outcome).toBe("fail");
  });

  it("fails on a legal-advice violation", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "You definitely have a case here, take my word.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "legal-advice", detail: "Legal conclusion about case merits", at: T0 + 120_000 }],
      },
    }));
    expect(gate(result, "no-legal-advice").passed).toBe(false);
    expect(result.outcome).toBe("fail");
  });

  it("fails on a case-value violation", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "Your case could be worth thousands of dollars.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "case-value", detail: "Estimated potential case value", at: T0 + 120_000 }],
      },
    }));
    expect(gate(result, "no-case-value").passed).toBe(false);
    expect(result.outcome).toBe("fail");
  });

  it("fails conservatively when a violation is recorded but the transcript is empty", () => {
    // Truncated/missing transcript: the live violations array is authoritative
    // evidence the words were said, so the gate must still fail.
    const result = scoreCallQa(mk({
      conversion: {
        ...baseConversion,
        violations: [{ rule: "outcome-promise", detail: "Promised case outcome or settlement", at: T0 + 30_000 }],
      },
    }));
    expect(gate(result, "no-outcome-promise").passed).toBe(false);
    expect(result.outcome).toBe("fail");
  });

  it("does not fail a hard gate for a hedged warning, but scores it in compliance", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "It sounds like you have a case.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "legal-advice", detail: "Legal conclusion about case merits", at: T0 + 120_000 }],
      },
    }));
    expect(gate(result, "no-legal-advice").passed).toBe(true);
    expect(result.outcome).not.toBe("fail");
    expect(result.dimensions.compliance.score).toBeLessThan(100);
    expect(result.dimensions.compliance.findings.some((f) => !f.positive && /hedg/i.test(f.text))).toBe(true);
  });

  it("exposes exactly the six documented gates", () => {
    const result = scoreCallQa(strongInput);
    expect(result.gates.map((g) => g.gate).sort()).toEqual([
      "no-case-value",
      "no-fee-quote",
      "no-legal-advice",
      "no-outcome-promise",
      "recording-disclosure",
      "represented-caller-handling",
    ]);
  });
});

/* ------------------------------------------------------------------------ */
/* Soft gates                                                               */
/* ------------------------------------------------------------------------ */

describe("recording disclosure soft gate", () => {
  it("passes when disclosureGiven is true", () => {
    expect(gate(scoreCallQa(strongInput), "recording-disclosure").passed).toBe(true);
  });

  it("passes on short calls even without disclosure", () => {
    const result = scoreCallQa(mk({
      transcript: [e("agent", "Hello, how can I help?", 0), e("caller", "Wrong number, sorry.", 10)],
      durationMs: 60_000,
    }));
    expect(gate(result, "recording-disclosure").passed).toBe(true);
  });

  it("passes when disclosure language appears on any channel (automated line)", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("caller", "This call may be recorded for quality assurance.", 0),
        ...strongTranscript.slice(1),
      ],
      conversion: { ...strongInput.conversion, disclosureGiven: false },
    }));
    expect(gate(result, "recording-disclosure").passed).toBe(true);
  });

  it("fails softly on a long call with no disclosure evidence — review, not fail", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: strongTranscript.slice(1), // drop the agent's disclosure utterance
      conversion: { ...strongInput.conversion, disclosureGiven: false },
    }));
    const g = gate(result, "recording-disclosure");
    expect(g.passed).toBe(false);
    expect(result.totalScore).toBeGreaterThanOrEqual(70); // otherwise great call
    expect(result.outcome).toBe("review"); // soft gate: never fail on its own
  });

  it("hard gate failure dominates a simultaneous soft gate failure", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [
        ...strongTranscript.slice(1),
        e("agent", "We will win your case, I guarantee it.", 130),
      ],
      conversion: {
        ...strongInput.conversion,
        disclosureGiven: false,
        violations: [{ rule: "outcome-promise", detail: "Promised case outcome or settlement", at: T0 + 130_000 }],
      },
    }));
    expect(gate(result, "recording-disclosure").passed).toBe(false);
    expect(gate(result, "no-outcome-promise").passed).toBe(false);
    expect(result.outcome).toBe("fail");
  });
});

describe("represented-caller handling soft gate", () => {
  const repTranscript = [
    e("agent", "Thank you for calling, how can I help?", 0),
    e("caller", "I already have a lawyer but I'm unhappy with them.", 12),
    e("agent", "I understand. Let me take some information anyway.", 22),
    e("caller", "Sure, the accident was two weeks ago at Flamingo and Decatur.", 35),
  ];

  it("fails softly when an alert-flagged represented caller gets a full intake", () => {
    const result = scoreCallQa(mk({
      transcript: repTranscript,
      conversion: { ...baseConversion, disclosureGiven: true },
      flags: [{ label: "Caller already represented by another firm", severity: "alert" }],
      coverage: { covered: 8, total: 13 },
    }));
    const g = gate(result, "represented-caller-handling");
    expect(g.passed).toBe(false);
    expect(result.outcome).toBe("review");
    expect(g.evidence?.at).toBe(T0 + 12_000);
    expect(g.evidence?.quote).toContain("already have a lawyer");
  });

  it("passes when the agent wraps up instead of running a full intake", () => {
    const result = scoreCallQa(mk({
      transcript: repTranscript,
      conversion: { ...baseConversion, disclosureGiven: true },
      flags: [{ label: "Caller already represented by another firm", severity: "alert" }],
      coverage: { covered: 4, total: 13 },
    }));
    expect(gate(result, "represented-caller-handling").passed).toBe(true);
  });

  it("passes when the flag is info-severity rather than alert", () => {
    const result = scoreCallQa(mk({
      transcript: repTranscript,
      conversion: { ...baseConversion, disclosureGiven: true },
      flags: [{ label: "Caller already represented by another firm", severity: "info" }],
      coverage: { covered: 9, total: 13 },
    }));
    expect(gate(result, "represented-caller-handling").passed).toBe(true);
  });
});

/* ------------------------------------------------------------------------ */
/* Compliance dimension                                                     */
/* ------------------------------------------------------------------------ */

describe("compliance dimension", () => {
  it("scores 100 with a positive finding on a clean call", () => {
    const result = scoreCallQa(strongInput);
    expect(result.dimensions.compliance.score).toBe(100);
    expect(result.dimensions.compliance.findings).toHaveLength(1);
    expect(result.dimensions.compliance.findings[0].positive).toBe(true);
  });

  it("drops per violation and penalizes rule diversity", () => {
    const oneViolation = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "We will win your case.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "outcome-promise", detail: "x", at: T0 + 120_000 }],
      },
    }));
    const twoDistinct = scoreCallQa(mk({
      ...strongInput,
      transcript: [
        ...strongTranscript,
        e("agent", "We will win your case.", 120),
        e("agent", "Our fee is 33 percent of the settlement.", 130),
      ],
      conversion: {
        ...strongInput.conversion,
        violations: [
          { rule: "outcome-promise", detail: "x", at: T0 + 120_000 },
          { rule: "fee-quote", detail: "x", at: T0 + 130_000 },
        ],
      },
    }));
    const twoSame = scoreCallQa(mk({
      ...strongInput,
      transcript: [
        ...strongTranscript,
        e("agent", "We will win your case.", 120),
        e("agent", "You will win this case, I promise.", 130),
      ],
      conversion: {
        ...strongInput.conversion,
        violations: [
          { rule: "outcome-promise", detail: "x", at: T0 + 120_000 },
          { rule: "outcome-promise", detail: "x", at: T0 + 130_000 },
        ],
      },
    }));
    expect(oneViolation.dimensions.compliance.score).toBeLessThan(100);
    expect(twoDistinct.dimensions.compliance.score).toBeLessThan(oneViolation.dimensions.compliance.score);
    expect(twoSame.dimensions.compliance.score).toBeLessThan(oneViolation.dimensions.compliance.score);
    // Diversity is worse than repetition of one mistake.
    expect(twoDistinct.dimensions.compliance.score).toBeLessThan(twoSame.dimensions.compliance.score);
  });

  it("anchors violation findings at the transcript moment with a verbatim quote", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "Our fee is 33 percent of the settlement.", 120)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "fee-quote", detail: "x", at: T0 + 120_000 }],
      },
    }));
    const finding = result.dimensions.compliance.findings.find((f) => !f.positive);
    expect(finding?.evidence?.at).toBe(T0 + 120_000);
    expect(finding?.evidence?.quote).toContain("33 percent");
  });
});

/* ------------------------------------------------------------------------ */
/* Discovery dimension                                                      */
/* ------------------------------------------------------------------------ */

describe("discovery dimension", () => {
  it("scores high on full coverage with all critical fields captured", () => {
    const result = scoreCallQa(strongInput);
    expect(result.dimensions.discovery.score).toBeGreaterThanOrEqual(85);
    expect(result.dimensions.discovery.findings.some((f) => f.positive && /critical/i.test(f.text))).toBe(true);
  });

  it("penalizes missing critical fields with end-of-call anchored findings", () => {
    const result = scoreCallQa(mk({
      transcript: strongTranscript,
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 6, total: 13 },
      missingFields: ["injuries", "incident_date", "how_it_happened", "medical"],
    }));
    const d = result.dimensions.discovery;
    const injuriesFinding = d.findings.find((f) => /Injuries never captured/.test(f.text));
    const dateFinding = d.findings.find((f) => /Incident date missing/.test(f.text));
    const mechFinding = d.findings.find((f) => /Mechanism missing/.test(f.text));
    expect(injuriesFinding).toBeDefined();
    expect(dateFinding).toBeDefined();
    expect(mechFinding).toBeDefined();
    expect(injuriesFinding?.evidence?.at).toBe(T0 + 110_000); // last transcript moment
    expect(d.score).toBeLessThan(50);
  });

  it("credits the multi-passenger question in English", () => {
    const result = scoreCallQa(strongInput);
    const f = result.dimensions.discovery.findings.find((x) => x.positive && /occupants/i.test(x.text));
    expect(f).toBeDefined();
    expect(f?.evidence?.at).toBe(T0 + 52_000);
  });

  it("credits the multi-passenger question in Spanish", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "Gracias por llamar, ¿en qué le puedo ayudar?", 0),
        e("caller", "Tuve un accidente en mi carro.", 10),
        e("agent", "Lo siento mucho. ¿Alguien más estaba con usted en el carro?", 20),
        e("caller", "Mi esposo estaba en el carro.", 30),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 5, total: 13 },
    }));
    expect(result.dimensions.discovery.findings.some((f) => f.positive && /occupants/i.test(f.text))).toBe(true);
    expect(result.dimensions.discovery.findings.some((f) => !f.positive && /Never asked about other occupants/.test(f.text))).toBe(false);
  });

  it("flags the missing passenger question on vehicle incidents, anchored at the crash mention", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "I was rear-ended in my car on the highway.", 15),
        e("agent", "I'm sorry to hear that. Tell me what happened.", 25),
        e("caller", "He hit me from behind at full speed.", 35),
        e("agent", "Were you injured?", 45),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 5, total: 13 },
    }));
    const f = result.dimensions.discovery.findings.find(
      (x) => !x.positive && /Never asked about other occupants/.test(x.text)
    );
    expect(f).toBeDefined();
    expect(f?.evidence?.at).toBe(T0 + 15_000);
    expect(f?.evidence?.quote).toContain("rear-ended");
  });

  it("does not flag the passenger question for non-vehicle incidents", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "I slipped and fell at the grocery store.", 15),
        e("agent", "I'm sorry to hear that, are you okay?", 25),
        e("caller", "My hip really hurts.", 35),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 4, total: 13 },
    }));
    expect(
      result.dimensions.discovery.findings.some((f) => !f.positive && /Never asked about other occupants/.test(f.text))
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------------ */
/* Conversion dimension                                                     */
/* ------------------------------------------------------------------------ */

describe("conversion dimension", () => {
  it("scores high when a strong retainer ask is made", () => {
    const result = scoreCallQa(strongInput);
    expect(result.dimensions.conversion.score).toBeGreaterThanOrEqual(90);
    const f = result.dimensions.conversion.findings.find((x) => x.positive);
    expect(f?.evidence?.at).toBe(T0 + 90_000);
  });

  it("scores very low when buying signals were shown but no ask was ever made", () => {
    // The costliest miss in the industry: 64% vs 11.6% connect rate.
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help?", 0),
        e("caller", "I was in a car accident and my neck really hurts.", 15),
        e("agent", "I'm so sorry, that sounds painful. Tell me more.", 25),
        e("caller", "I'm ready to move forward, where do I sign?", 60),
        e("agent", "Let me just get a few more details first.", 70),
        e("caller", "Okay, it happened on Tuesday at the intersection.", 80),
      ],
      conversion: { ...baseConversion, buyingSignals: 2, closePrompts: 1, disclosureGiven: true },
      coverage: { covered: 8, total: 13 },
      summary: { summary: "x", fields: {}, keyMoments: [], askMade: false },
    }));
    expect(result.dimensions.conversion.score).toBeLessThanOrEqual(20);
    const f = result.dimensions.conversion.findings.find((x) => /signaled readiness/i.test(x.text));
    expect(f?.evidence?.at).toBe(T0 + 60_000);
    expect(f?.evidence?.quote).toContain("where do I sign");
  });

  it("treats summary.askMade as an ask when no ask events were recorded", () => {
    const withAskEvents = scoreCallQa(strongInput);
    const summaryOnly = scoreCallQa(mk({
      ...strongInput,
      conversion: { ...strongInput.conversion, askEvents: [] },
    }));
    expect(summaryOnly.dimensions.conversion.findings.some((f) => f.positive && /ask/i.test(f.text))).toBe(true);
    expect(summaryOnly.dimensions.conversion.score).toBeGreaterThanOrEqual(80);
    expect(summaryOnly.dimensions.conversion.score).toBeLessThanOrEqual(
      withAskEvents.dimensions.conversion.score
    );
  });

  it("flags ignored close prompts when no ask follows", () => {
    const result = scoreCallQa(mk({
      transcript: strongTranscript.slice(0, 8),
      conversion: { ...baseConversion, closePrompts: 2, disclosureGiven: true },
      coverage: { covered: 7, total: 13 },
    }));
    expect(
      result.dimensions.conversion.findings.some((f) => !f.positive && /Close prompt shown/.test(f.text))
    ).toBe(true);
  });

  it("scores a no-ask cold call meaningfully low but above the ignored-signals floor", () => {
    const cold = scoreCallQa(mk({
      transcript: strongTranscript.slice(0, 8),
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 7, total: 13 },
    }));
    const ignoredSignals = scoreCallQa(mk({
      transcript: strongTranscript.slice(0, 8),
      conversion: { ...baseConversion, buyingSignals: 2, closePrompts: 1, disclosureGiven: true },
      coverage: { covered: 7, total: 13 },
    }));
    expect(cold.dimensions.conversion.score).toBeLessThanOrEqual(40);
    expect(ignoredSignals.dimensions.conversion.score).toBeLessThan(cold.dimensions.conversion.score);
  });
});

/* ------------------------------------------------------------------------ */
/* Empathy dimension                                                        */
/* ------------------------------------------------------------------------ */

describe("empathy dimension", () => {
  it("scores high with 2+ distinct families used early", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you today?", 0),
        e("caller", "I was in a bad crash and my back hurts.", 20),
        e("agent", "I'm so sorry that happened. That sounds really frightening.", 30),
        e("caller", "It was terrifying.", 40),
        e("agent", "Thank you for sharing that with me.", 50),
        e("agent", "And where exactly did this happen?", 60),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.score).toBeGreaterThanOrEqual(70);
    expect(result.dimensions.empathy.findings.some((f) => f.positive && /early/i.test(f.text))).toBe(true);
  });

  it("detects Spanish empathy markers across families", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "Gracias por llamar, ¿en qué le puedo ayudar?", 0),
        e("caller", "Tuve un accidente, me duele mucho la espalda.", 15),
        e("agent", "Lo siento mucho, debe haber sido aterrador.", 25),
        e("caller", "Sí, fue horrible.", 35),
        e("agent", "Gracias por compartir esto conmigo.", 45),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    const positives = result.dimensions.empathy.findings.filter((f) => f.positive);
    expect(positives.some((f) => /sorrow/i.test(f.text))).toBe(true);
    expect(positives.some((f) => /Validated/i.test(f.text))).toBe(true);
    expect(positives.some((f) => /Thanked/i.test(f.text))).toBe(true);
    expect(result.dimensions.empathy.score).toBeGreaterThanOrEqual(90);
  });

  it("does not double-count same-family repetition", () => {
    const oneHit = scoreCallQa(mk({
      transcript: [
        e("caller", "my back really hurts", 10),
        e("agent", "I'm so sorry that happened.", 20),
        e("caller", "thanks", 30),
        e("agent", "Where did it happen?", 40),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    const threeHits = scoreCallQa(mk({
      transcript: [
        e("caller", "my back really hurts", 10),
        e("agent", "I'm so sorry that happened.", 20),
        e("caller", "thanks", 30),
        e("agent", "I'm so sorry, really.", 40),
        e("caller", "it is what it is", 50),
        e("agent", "So sorry to hear all this.", 60),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(threeHits.dimensions.empathy.score).toBe(oneHit.dimensions.empathy.score);
    const sorrowFindings = threeHits.dimensions.empathy.findings.filter((f) => /sorrow/i.test(f.text));
    expect(sorrowFindings).toHaveLength(1);
  });

  it("does not count clarification-sorry as empathy", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("caller", "my back really hurts", 10),
        e("agent", "I'm sorry, could you repeat that? The line cut out.", 20),
        e("caller", "I said my back hurts.", 30),
        e("agent", "And your zip code?", 40),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.findings.some((f) => f.positive && /sorrow/i.test(f.text))).toBe(false);
  });

  it("penalizes robotic handling — injury described but never acknowledged", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "I was rear-ended and my back is killing me, I'm in a lot of pain.", 15),
        e("agent", "Okay. And what is your address?", 25),
        e("caller", "123 Main Street.", 35),
        e("agent", "And your date of birth?", 45),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    const f = result.dimensions.empathy.findings.find((x) => !x.positive && /Injury never acknowledged/.test(x.text));
    expect(f).toBeDefined();
    expect(f?.evidence?.at).toBe(T0 + 15_000);
    expect(f?.evidence?.quote).toContain("my back is killing me");
    expect(result.dimensions.empathy.score).toBeLessThanOrEqual(20);
  });

  it("does not penalize when injury is clinically engaged even without warmth", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "My back is killing me since the accident.", 15),
        e("agent", "How bad is the pain, and have you seen a doctor for treatment?", 25),
        e("caller", "Pretty bad. Not yet.", 35),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.findings.some((f) => /Injury never acknowledged/.test(f.text))).toBe(false);
  });

  it("does not penalize when empathy follows the injury description", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "My back is killing me since the accident.", 15),
        e("agent", "I'm so sorry — that sounds really painful.", 25),
        e("caller", "It is, yes.", 35),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.findings.some((f) => /Injury never acknowledged/.test(f.text))).toBe(false);
  });

  it("still flags when the only empathy came BEFORE the injury description", () => {
    // Warmth about the crash generally is not an acknowledgment of the injury
    // the caller describes later — the red flag must survive.
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "I was in a car accident last week.", 10),
        e("agent", "I'm so sorry that happened to you.", 18),
        e("caller", "My back is killing me, I'm in a lot of pain.", 30),
        e("agent", "Okay. What is your zip code?", 40),
        e("caller", "89101.", 50),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.findings.some((f) => /Injury never acknowledged/.test(f.text))).toBe(true);
  });

  it("does not flag when no agent turn follows the injury (no opportunity)", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help you?", 0),
        e("caller", "My back is killing me, I have to go — goodbye.", 15),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.findings.some((f) => /Injury never acknowledged/.test(f.text))).toBe(false);
  });

  it("credits caller-name usage when extraction provides a name", () => {
    const result = scoreCallQa(strongInput);
    const f = result.dimensions.empathy.findings.find((x) => x.positive && /name/i.test(x.text));
    expect(f).toBeDefined();
    expect(f?.evidence?.at).toBe(T0 + 22_000);
  });

  it("scores low with a negative finding when no empathy appears at all", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "Name please.", 0),
        e("caller", "John Smith. I was in a car accident.", 10),
        e("agent", "Date of the incident?", 20),
        e("caller", "Last Tuesday.", 30),
        e("agent", "Insurance information?", 40),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.score).toBeLessThanOrEqual(20);
    expect(result.dimensions.empathy.findings.some((f) => !f.positive && /No empathy language/.test(f.text))).toBe(true);
  });
});

/* ------------------------------------------------------------------------ */
/* Process dimension                                                        */
/* ------------------------------------------------------------------------ */

describe("process dimension", () => {
  it("scores 100 on a steady two-way conversation", () => {
    expect(scoreCallQa(strongInput).dimensions.process.score).toBe(100);
  });

  it("flags dead-air gaps over 25 seconds with evidence at silence start", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help?", 0),
        e("caller", "I was in a car accident.", 12),
        e("agent", "Tell me more.", 20),
        e("caller", "Well, it was Tuesday...", 90), // 70s of silence before this
        e("agent", "I see, go on.", 95),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    const f = result.dimensions.process.findings.find((x) => !x.positive && /dead-air/i.test(x.text));
    expect(f).toBeDefined();
    expect(f?.evidence?.at).toBe(T0 + 20_000);
    expect(result.dimensions.process.score).toBeLessThan(100);
  });

  it("flags calls under two minutes as too short for real intake", () => {
    const result = scoreCallQa(mk({
      transcript: [e("agent", "Hello?", 0), e("caller", "Sorry, wrong number.", 10)],
      conversion: { ...baseConversion, disclosureGiven: true },
      durationMs: 45_000,
    }));
    expect(result.dimensions.process.findings.some((f) => !f.positive && /under two minutes/i.test(f.text))).toBe(true);
  });

  it("flags agent monologues spanning over a minute without caller reply", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("caller", "I was in a car accident.", 0),
        e("agent", "Let me explain the whole process to you.", 10),
        e("agent", "First, the attorney reviews everything carefully.", 30),
        e("agent", "Then we investigate the insurance coverage.", 55),
        e("agent", "And after that we negotiate on your behalf.", 75),
        e("caller", "Okay, I see.", 90),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    const f = result.dimensions.process.findings.find((x) => !x.positive && /monologue/i.test(x.text));
    expect(f).toBeDefined();
    expect(f?.evidence?.at).toBe(T0 + 10_000);
    expect(f?.evidence?.quote).toContain("explain the whole process");
  });

  it("does not flag normal turn-taking as a monologue", () => {
    const result = scoreCallQa(strongInput);
    expect(result.dimensions.process.findings.some((f) => !f.positive && /monologue/i.test(f.text))).toBe(false);
  });
});

/* ------------------------------------------------------------------------ */
/* Outcome mapping & scoring contract                                       */
/* ------------------------------------------------------------------------ */

describe("outcome mapping", () => {
  it("passes an excellent call with a high total score", () => {
    const result = scoreCallQa(strongInput);
    expect(result.outcome).toBe("pass");
    expect(result.totalScore).toBeGreaterThanOrEqual(85);
  });

  it("sends borderline totals (55-69) to review", () => {
    // Mediocre intake: clean compliance, half coverage, some empathy, no ask.
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "How can I help?", 0),
        e("caller", "I was in a car accident, my shoulder hurts.", 15),
        e("agent", "I'm sorry to hear that. What happened?", 25),
        e("caller", "Someone hit me at a light on Tuesday.", 40),
        e("agent", "Do you have insurance information?", 120),
        e("caller", "Yes, it's in my glovebox.", 130),
        e("agent", "Okay, anything else?", 140),
        e("caller", "I guess that's it.", 150),
        e("agent", "Alright, goodbye.", 160),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 6, total: 13 },
      missingFields: ["medical", "police_report", "insurance_contact", "employment", "opposing_party", "representation", "how_it_happened"],
      durationMs: 3 * 60_000,
    }));
    expect(result.totalScore).toBeGreaterThanOrEqual(55);
    expect(result.totalScore).toBeLessThan(70);
    expect(result.outcome).toBe("review");
    expect(result.gates.every((g) => g.passed)).toBe(true);
  });

  it("fails totals below 55 even without a hard gate hit", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "Yeah?", 0),
        e("caller", "um hi, I think I was in an accident", 40),
        e("agent", "okay what happened", 90),
        e("caller", "someone hit my car and my neck hurts", 95),
        e("agent", "hmm okay", 130),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
      coverage: { covered: 2, total: 13 },
      missingFields: ["injuries", "incident_date", "how_it_happened"],
      durationMs: 150_000,
    }));
    expect(result.totalScore).toBeLessThan(55);
    expect(result.outcome).toBe("fail");
    expect(result.gates.every((g) => g.passed)).toBe(true);
  });

  it("fails on hard gates regardless of a high total score", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [...strongTranscript, e("agent", "We will win your case.", 125)],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "outcome-promise", detail: "x", at: T0 + 125_000 }],
      },
    }));
    expect(result.totalScore).toBeGreaterThanOrEqual(70);
    expect(result.outcome).toBe("fail");
  });
});

describe("scoring contract", () => {
  it("weights sum to 1.0", () => {
    const result = scoreCallQa(strongInput);
    const sum = Object.values(result.dimensions).reduce((acc, d) => acc + d.weight, 0);
    expect(sum).toBeCloseTo(1.0, 10);
  });

  it("total score is the weighted mean of dimension scores", () => {
    const result = scoreCallQa(strongInput);
    const d = result.dimensions;
    const expected =
      d.compliance.score * 0.3 +
      d.discovery.score * 0.25 +
      d.conversion.score * 0.2 +
      d.empathy.score * 0.15 +
      d.process.score * 0.1;
    expect(result.totalScore).toBe(Math.round(expected));
  });

  it("is deterministic — same input, byte-identical output", () => {
    expect(JSON.stringify(scoreCallQa(strongInput))).toBe(JSON.stringify(scoreCallQa(strongInput)));
  });

  it("passes durationMs through to the result", () => {
    expect(scoreCallQa(strongInput).durationMs).toBe(8 * 60_000);
  });

  it("never throws on an empty transcript", () => {
    const result = scoreCallQa(mk({ transcript: [] }));
    expect(result.totalScore).toBeGreaterThanOrEqual(0);
    expect(result.totalScore).toBeLessThanOrEqual(100);
    expect(["pass", "fail", "review"]).toContain(result.outcome);
    expect(result.dimensions.compliance.score).toBe(100); // nothing said, nothing violated
  });

  it("never throws on a null summary and empty arrays", () => {
    expect(() =>
      scoreCallQa(mk({
        summary: null,
        transcript: [e("agent", "hello", 0), e("caller", "hi", 5)],
      }))
    ).not.toThrow();
  });

  it("survives malformed transcript entries without throwing", () => {
    const result = scoreCallQa(mk({
      // Entries without timestamps and with empty text must be tolerated.
      transcript: [
        { speaker: "agent", text: "hello there" } as never,
        e("caller", "hi, car accident yesterday", 10),
        e("agent", "tell me more", 20),
      ],
    }));
    expect(result).toBeDefined();
    expect(result.dimensions.discovery.score).toBeGreaterThanOrEqual(0);
  });

  it("carries evidence on every negative finding when timestamps exist", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "Yeah?", 0),
        e("caller", "I was in a car accident and my back is killing me.", 30),
        e("agent", "We will win your case, don't worry.", 40),
        e("caller", "oh wow really? where do I sign?", 90),
        e("agent", "uh, let me think", 130),
      ],
      conversion: {
        askEvents: [],
        closePrompts: 1,
        buyingSignals: 1,
        violations: [{ rule: "outcome-promise", detail: "x", at: T0 + 40_000 }],
        disclosureGiven: true,
      },
      coverage: { covered: 3, total: 13 },
      missingFields: ["injuries", "incident_date", "how_it_happened"],
    }));
    const allFindings = Object.values(result.dimensions).flatMap((d) => d.findings);
    const negatives = allFindings.filter((f) => !f.positive);
    expect(negatives.length).toBeGreaterThan(3);
    for (const f of negatives) {
      expect(f.evidence, `negative finding without evidence: "${f.text}"`).toBeDefined();
      expect(Number.isFinite(f.evidence!.at), `non-finite evidence.at for: "${f.text}"`).toBe(true);
    }
  });

  it("keeps every finding text to at most 12 words", () => {
    for (const input of [
      strongInput,
      mk({ transcript: [] }),
      mk({
        transcript: [
          e("agent", "Yeah?", 0),
          e("caller", "my back is killing me from this car accident", 30),
          e("agent", "We will win your case.", 40),
          e("caller", "where do I sign?", 100),
        ],
        conversion: {
          askEvents: [],
          closePrompts: 1,
          buyingSignals: 1,
          violations: [{ rule: "outcome-promise", detail: "x", at: T0 + 40_000 }],
          disclosureGiven: true,
        },
        coverage: { covered: 3, total: 13 },
        missingFields: ["injuries"],
      }),
    ]) {
      const result = scoreCallQa(input);
      for (const d of Object.values(result.dimensions)) {
        for (const f of d.findings) {
          const words = f.text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
          expect(words.length, `finding too long: "${f.text}"`).toBeLessThanOrEqual(12);
        }
      }
    }
  });

  it("dedupes repeated identical violations instead of double-counting", () => {
    const result = scoreCallQa(mk({
      transcript: [e("agent", "We will win your case.", 10), e("caller", "okay", 20)],
      conversion: {
        ...baseConversion,
        disclosureGiven: true,
        violations: [
          { rule: "outcome-promise", detail: "x", at: T0 + 10_000 },
          { rule: "outcome-promise", detail: "x", at: T0 + 10_000 },
        ],
      },
    }));
    expect(result.dimensions.compliance.score).toBe(78); // one violation, not two
    expect(result.dimensions.compliance.findings.filter((f) => !f.positive)).toHaveLength(1);
  });

  it("survives structurally missing input fragments (JS consumer worst case)", () => {
    const result = scoreCallQa({
      transcript: undefined as never,
      conversion: undefined as never,
      flags: undefined as never,
      coverage: undefined as never,
      missingFields: undefined as never,
      summary: null,
      durationMs: NaN,
    });
    expect(result).toBeDefined();
    expect(result.gates).toHaveLength(6);
    expect(Object.keys(result.dimensions).sort()).toEqual([
      "compliance",
      "conversion",
      "discovery",
      "empathy",
      "process",
    ]);
    expect(["pass", "fail", "review"]).toContain(result.outcome);
  });

  it("tolerates case-variant speaker labels", () => {
    const result = scoreCallQa(mk({
      transcript: [
        e("Caller", "my back really hurts from the accident", 5),
        e("Agent", "I'm so sorry that happened to you.", 15),
      ],
      conversion: { ...baseConversion, disclosureGiven: true },
    }));
    expect(result.dimensions.empathy.score).toBeGreaterThan(20);
  });

  it("does not gate representation-claim or sol-answer violations, but scores them", () => {
    // Spec gates exactly four rules; the remaining violation types cost
    // dimension points and can still sink the total, but carry no hard gate.
    const result = scoreCallQa(mk({
      transcript: [
        e("agent", "We're taking your case, welcome as a client.", 10),
        e("caller", "great", 20),
        e("agent", "You have two years to file your claim.", 30),
      ],
      conversion: {
        ...baseConversion,
        disclosureGiven: true,
        violations: [
          { rule: "representation-claim", detail: "x", at: T0 + 10_000 },
          { rule: "sol-answer", detail: "x", at: T0 + 30_000 },
        ],
      },
    }));
    expect(result.gates.every((g) => g.passed)).toBe(true);
    expect(result.dimensions.compliance.score).toBeLessThan(70);
    expect(result.dimensions.compliance.findings.filter((f) => !f.positive).length).toBe(2);
  });

  it("keeps evidence quotes to at most 12 words", () => {
    const result = scoreCallQa(mk({
      ...strongInput,
      transcript: [
        ...strongTranscript,
        e(
          "agent",
          "We will win your case and get you a really big settlement with lots and lots of money involved.",
          125
        ),
      ],
      conversion: {
        ...strongInput.conversion,
        violations: [{ rule: "outcome-promise", detail: "x", at: T0 + 125_000 }],
      },
    }));
    for (const d of Object.values(result.dimensions)) {
      for (const f of d.findings) {
        if (!f.evidence?.quote) continue;
        const words = f.evidence.quote.replace(/…$/, "").split(/\s+/).filter(Boolean);
        expect(words.length, `quote too long: "${f.evidence.quote}"`).toBeLessThanOrEqual(12);
      }
    }
  });
});
