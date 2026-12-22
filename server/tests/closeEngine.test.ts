import { describe, it, expect } from "vitest";
import {
  detectAsk,
  detectBuyingSignal,
  evaluateClose,
  shouldPromptPassengers,
  isMotorVehicleIncident,
  type CloseContext,
} from "../src/assist/closeEngine";

// ---------------------------------------------------------------------------
// detectAsk — EN retainer
// ---------------------------------------------------------------------------

describe("detectAsk — retainer EN", () => {
  it("fires on first-person send offers", () => {
    expect(detectAsk("I can send you the retainer right now")?.type).toBe("retainer");
    expect(detectAsk("I'll text you the agreement")?.type).toBe("retainer");
    expect(detectAsk("We can email the paperwork over today")?.type).toBe("retainer");
    expect(detectAsk("Let me send over the retainer while we're talking")?.type).toBe("retainer");
    expect(detectAsk("I'm going to send you the contract right now")?.type).toBe("retainer");
  });

  it("fires on the question-form close", () => {
    // Agents ask the close as often as they declare it.
    expect(detectAsk("Can I send you the retainer?")?.type).toBe("retainer");
    expect(detectAsk("do you want me to text you the agreement?")?.type).toBe("retainer");
    expect(detectAsk("would you like me to email the paperwork?")?.type).toBe("retainer");
  });

  it("fires on signature framings", () => {
    expect(detectAsk("you can sign the agreement right now")?.type).toBe("retainer");
    expect(detectAsk("I can send the retainer for you to sign")?.type).toBe("retainer");
    expect(detectAsk("I can send you the DocuSign right now")?.type).toBe("retainer");
  });

  it("returns the matched substring for analytics", () => {
    const hit = detectAsk("I can send you the retainer right now");
    expect(hit).not.toBeNull();
    expect(hit!.matchedText.toLowerCase()).toContain("send");
    expect(hit!.matchedText.toLowerCase()).toContain("retainer");
  });

  it("does NOT fire on informational process talk (precision guard)", () => {
    expect(detectAsk("The attorney will review your case")).toBeNull();
    expect(detectAsk("The attorney reviews every case personally")).toBeNull();
    // anti-close advice: insurance paperwork is not our retainer
    expect(detectAsk("the insurance company will send you paperwork — don't sign anything")).toBeNull();
    expect(detectAsk("the adjuster may send you paperwork")).toBeNull();
    // "I know…" is not an offer — the modal must be adjacent to the verb
    expect(detectAsk("I know the insurance will send you paperwork")).toBeNull();
    // bare "documents/information" is not the retainer
    expect(detectAsk("You can sign the documents whenever you want")).toBeNull();
    expect(detectAsk("I can send you the information")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectAsk — EN consult
// ---------------------------------------------------------------------------

describe("detectAsk — consult EN", () => {
  it("fires on scheduling offers", () => {
    expect(detectAsk("I can schedule your free consultation right now")?.type).toBe("consult");
    expect(detectAsk("Let me book you with the attorney")?.type).toBe("consult");
    expect(detectAsk("we can set up an appointment for you")?.type).toBe("consult");
    expect(detectAsk("I'd like to schedule a consultation with our attorney")?.type).toBe("consult");
  });

  it("fires on booking confirmations (the ask just happened)", () => {
    expect(detectAsk("Your consultation is scheduled for Tuesday")?.type).toBe("consult");
    expect(detectAsk("okay, the appointment is booked")?.type).toBe("consult");
  });

  it("does NOT fire on informational consult mentions", () => {
    expect(detectAsk("The consultation is completely free")).toBeNull();
    expect(detectAsk("The attorney will review your case during the consultation")).toBeNull();
    expect(detectAsk("do you have an appointment already?")).toBeNull();
  });

  it("does NOT fire on medical-care reminders (the 'make sure' trap)", () => {
    // "make sure you keep the appointment" is care guidance, not a booking.
    expect(detectAsk("make sure you keep the appointment with your doctor")).toBeNull();
    expect(detectAsk("make sure you get to the appointment on time")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectAsk — EN callback
// ---------------------------------------------------------------------------

describe("detectAsk — callback EN", () => {
  it("fires on first-person callback commitments", () => {
    expect(detectAsk("I'll call you tomorrow at 2")?.type).toBe("callback");
    expect(detectAsk("Someone from our office will call you this afternoon")?.type).toBe("callback");
    expect(detectAsk("We will follow up with you on Monday")?.type).toBe("callback");
    expect(detectAsk("I'll get back to you by Friday")?.type).toBe("callback");
  });

  it("does NOT fire on caller-initiated phrasings", () => {
    expect(detectAsk("You can call us anytime")).toBeNull();
    expect(detectAsk("Feel free to call me back if anything comes up")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectAsk — EN nextstep (and the critical call-opener collision)
// ---------------------------------------------------------------------------

describe("detectAsk — nextstep EN", () => {
  it("fires on case-directed next-step offers", () => {
    expect(detectAsk("Shall we get started?")?.type).toBe("nextstep");
    expect(detectAsk("Let's get started on your case")?.type).toBe("nextstep");
    expect(detectAsk("Let me get you scheduled with our team")?.type).toBe("nextstep");
    expect(detectAsk("Let's get the ball rolling")?.type).toBe("nextstep");
    expect(detectAsk("We can get you signed up today")?.type).toBe("nextstep");
  });

  it("does NOT fire on call-opening 'let's get started' (critical precision case)", () => {
    // Agents OPEN calls this way — counting it as an ask would suppress the
    // close prompt for the entire call.
    expect(detectAsk("Alright, let's get started — can I get your name?")).toBeNull();
    expect(detectAsk("Before we get started, I need to let you know this call is recorded")).toBeNull();
  });

  it("does NOT fire on conditional or third-party framings", () => {
    // conditional on the caller deciding — informational, not an ask
    expect(detectAsk("we'll get the ball rolling on our end once you decide")).toBeNull();
    expect(detectAsk("we'll get the paperwork ready in case you decide")).toBeNull();
    expect(detectAsk("if you decide to hire us, we can start the process")).toBeNull();
    // third-party arrangement — the insurance getting the caller a rental
    expect(detectAsk("the insurance company should get you set up with a rental car")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectAsk — Spanish
// ---------------------------------------------------------------------------

describe("detectAsk — ES", () => {
  it("fires on retainer offers", () => {
    expect(detectAsk("Te puedo enviar el contrato")?.type).toBe("retainer");
    expect(detectAsk("Puede firmar el contrato ahora")?.type).toBe("retainer");
    expect(detectAsk("le mando el contrato por texto")?.type).toBe("retainer");
    expect(detectAsk("puedo enviarle el papeleo hoy")?.type).toBe("retainer");
    // subjunctive question-form close
    expect(detectAsk("¿quiere que le envíe el contrato?")?.type).toBe("retainer");
  });

  it("fires on consult booking and callbacks", () => {
    expect(detectAsk("Puedo programar su consulta")?.type).toBe("consult");
    expect(detectAsk("vamos a agendar una cita con el abogado")?.type).toBe("consult");
    expect(detectAsk("Le llamo mañana")?.type).toBe("callback");
    expect(detectAsk("te llamo el lunes en la tarde")?.type).toBe("callback");
    expect(detectAsk("te vuelvo a llamar")?.type).toBe("callback");
  });

  it("does NOT fire on the outbound-call opener (critical precision case)", () => {
    // Present-tense "le llamo porque…" describes the CURRENT call — counting
    // it as a callback ask at minute 1 would suppress close prompts all call.
    expect(detectAsk("le llamo porque recibimos su solicitud en línea")).toBeNull();
    expect(detectAsk("le llamo del bufete de abogados")).toBeNull();
  });

  it("does NOT fire on informational or negated speech", () => {
    expect(detectAsk("El abogado va a revisar su caso")).toBeNull();
    expect(detectAsk("La consulta es gratis")).toBeNull();
    // anti-close advice: don't sign the INSURANCE's contract
    expect(detectAsk("No firme el contrato del seguro")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectAsk — general
// ---------------------------------------------------------------------------

describe("detectAsk — general", () => {
  it("returns null for empty/trivial input", () => {
    expect(detectAsk("")).toBeNull();
    expect(detectAsk("hi")).toBeNull();
  });

  it("prioritizes retainer over weaker ask types in the same utterance", () => {
    const hit = detectAsk("Shall we get started? I can send you the retainer right now");
    expect(hit?.type).toBe("retainer");
  });

  it("survives the realistic non-ask agent speech battery", () => {
    // A broad sweep of things agents actually say during intake that must
    // never count as asks — each one is a regression guard.
    const battery = [
      "The attorney will review your case within 24 hours",
      "every case is reviewed by an attorney",
      "can you tell me what happened that day?",
      "I'm so sorry that happened to you",
      "were you transported to the hospital?",
      "did the police come to the scene?",
      "the insurance company is not on your side",
      "don't sign anything they send you",
      "no firme nada que le manden del seguro",
      "the adjuster will try to get you to settle cheap",
      "we work on contingency, so no fee unless we win",
      "you don't pay anything upfront",
      "the consultation doesn't cost you anything",
      "can you spell your last name for me?",
      "I can send you directions to our office",
      "let me explain how the process works",
      "here's what the next steps look like",
      "the next step is that the attorney reviews everything",
      "you can call us back anytime if you remember something",
      "you should get checked out even if you feel fine",
      "I want to make sure I have everything correct",
      "le voy a explicar cómo funciona el proceso",
      "el abogado revisa cada caso",
      "no tiene que pagar nada por adelantado",
      "si decide seguir adelante, aquí estamos",
      "me puede dar su nombre completo?",
    ];
    for (const text of battery) {
      expect(detectAsk(text), `false positive on: ${text}`).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// detectBuyingSignal
// ---------------------------------------------------------------------------

describe("detectBuyingSignal — EN", () => {
  it("fires on readiness phrases", () => {
    expect(detectBuyingSignal("How do we get started?")).toBe(true);
    expect(detectBuyingSignal("What's the next step?")).toBe(true);
    expect(detectBuyingSignal("what are the next steps")).toBe(true);
    expect(detectBuyingSignal("Sign me up")).toBe(true);
    expect(detectBuyingSignal("Let's do it")).toBe(true);
    expect(detectBuyingSignal("I'm ready to move forward")).toBe(true);
    expect(detectBuyingSignal("What do you need from me?")).toBe(true);
    expect(detectBuyingSignal("where do I sign?")).toBe(true);
    expect(detectBuyingSignal("I want to hire you")).toBe(true);
  });

  it("treats 'what happens now' as a borderline-positive opening", () => {
    expect(detectBuyingSignal("So what happens now?")).toBe(true);
    expect(detectBuyingSignal("what happens next?")).toBe(true);
  });

  it("does NOT fire on neutral information questions", () => {
    expect(detectBuyingSignal("Where is your office?")).toBe(false);
    expect(detectBuyingSignal("How much do you charge?")).toBe(false);
    expect(detectBuyingSignal("What time do you close?")).toBe(false);
  });

  it("does NOT fire on the classic PI false positives", () => {
    // "I'm in pain" must not match "i'm in"
    expect(detectBuyingSignal("I'm in a lot of pain")).toBe(false);
    // hesitation is not readiness
    expect(detectBuyingSignal("I'm not ready for that")).toBe(false);
    expect(detectBuyingSignal("I need to think about it")).toBe(false);
  });
});

describe("detectBuyingSignal — ES", () => {
  it("fires on readiness phrases", () => {
    expect(detectBuyingSignal("¿Qué sigue?")).toBe(true);
    expect(detectBuyingSignal("¿Cómo empezamos?")).toBe(true);
    expect(detectBuyingSignal("quiero firmar")).toBe(true);
    expect(detectBuyingSignal("estoy listo")).toBe(true);
    expect(detectBuyingSignal("estoy lista para empezar")).toBe(true);
    expect(detectBuyingSignal("¿qué necesita de mí?")).toBe(true);
    expect(detectBuyingSignal("¿dónde firmo?")).toBe(true);
    expect(detectBuyingSignal("quiero empezar ya")).toBe(true);
    expect(detectBuyingSignal("¿cómo le hacemos?")).toBe(true);
  });

  it("does NOT fire on hesitation or neutral questions", () => {
    expect(detectBuyingSignal("No estoy listo todavía")).toBe(false);
    expect(detectBuyingSignal("no estoy lista")).toBe(false);
    expect(detectBuyingSignal("¿Dónde está su oficina?")).toBe(false);
    expect(detectBuyingSignal("¿cuánto cobran?")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// evaluateClose
// ---------------------------------------------------------------------------

const NOW = 1_800_000_000_000;

function baseCtx(overrides: Partial<CloseContext> = {}): CloseContext {
  return {
    coveredCount: 0,
    totalFields: 11,
    scoreValue: 20,
    scoreTier: "low",
    hasAlertFlags: false,
    elapsedMs: 10 * 60_000, // 10 minutes — comfortably past every timing gate
    askEvents: [],
    buyingSignals: 0,
    nowMs: NOW,
    ...overrides,
  };
}

describe("evaluateClose — hard gates", () => {
  it("never prompts before 3 minutes even when everything is perfect", () => {
    const ctx = baseCtx({
      elapsedMs: 2 * 60_000 + 59_000,
      buyingSignals: 3,
      coveredCount: 11,
      scoreTier: "hot",
      scoreValue: 95,
    });
    expect(evaluateClose(ctx)).toBeNull();
  });

  it("never prompts into an alert flag even when everything else is perfect", () => {
    const ctx = baseCtx({
      hasAlertFlags: true,
      buyingSignals: 2,
      coveredCount: 10,
      scoreTier: "hot",
    });
    expect(evaluateClose(ctx)).toBeNull();
  });

  it("never prompts when any ask already happened", () => {
    for (const type of ["retainer", "consult", "callback", "nextstep"] as const) {
      const ctx = baseCtx({
        askEvents: [{ type, matchedText: "x" }],
        buyingSignals: 2,
        coveredCount: 10,
        scoreTier: "hot",
      });
      expect(evaluateClose(ctx)).toBeNull();
    }
  });

  it("returns null when no trigger rule is met", () => {
    expect(evaluateClose(baseCtx())).toBeNull();
    expect(evaluateClose(baseCtx({ scoreTier: "low", coveredCount: 11 }))).toBeNull();
  });
});

describe("evaluateClose — now rules", () => {
  it("prompts NOW on buying signal + coverage >= 6, regardless of tier", () => {
    const prompt = evaluateClose(baseCtx({ buyingSignals: 1, coveredCount: 6, elapsedMs: 4 * 60_000 }));
    expect(prompt).not.toBeNull();
    expect(prompt!.urgency).toBe("now");
    expect(prompt!.reason).toContain("buying");
    expect(prompt!.cardBody).toContain("retainer");
    expect(prompt!.followUp).toContain("text or email");
    expect(prompt!.cardTitle.split(/\s+/).length).toBeLessThanOrEqual(6);
  });

  it("does not fire the buying rule below coverage 6", () => {
    expect(evaluateClose(baseCtx({ buyingSignals: 1, coveredCount: 5 }))).toBeNull();
  });

  it("prompts NOW on hot tier + coverage >= 7 + elapsed >= 6m", () => {
    const prompt = evaluateClose(
      baseCtx({ scoreTier: "hot", scoreValue: 75, coveredCount: 7, elapsedMs: 6 * 60_000 })
    );
    expect(prompt).not.toBeNull();
    expect(prompt!.urgency).toBe("now");
    expect(prompt!.reason).toContain("hot");
  });

  it("hot rule does not fire before 6 minutes", () => {
    expect(
      evaluateClose(baseCtx({ scoreTier: "hot", coveredCount: 9, elapsedMs: 5 * 60_000 + 59_000 }))
    ).toBeNull();
  });

  it("hot rule does not fire below coverage 7", () => {
    expect(evaluateClose(baseCtx({ scoreTier: "hot", coveredCount: 6 }))).toBeNull();
  });

  it("buying-signal rule fires before 6 minutes (caller readiness overrides maturity)", () => {
    const prompt = evaluateClose(baseCtx({ buyingSignals: 1, coveredCount: 6, elapsedMs: 3 * 60_000 + 1_000 }));
    expect(prompt).not.toBeNull();
    expect(prompt!.urgency).toBe("now");
  });
});

describe("evaluateClose — soon rule", () => {
  it("prompts SOON on warm tier + coverage >= 8", () => {
    const prompt = evaluateClose(baseCtx({ scoreTier: "warm", scoreValue: 55, coveredCount: 8 }));
    expect(prompt).not.toBeNull();
    expect(prompt!.urgency).toBe("soon");
    expect(prompt!.reason).toContain("warm");
  });

  it("does not fire below coverage 8", () => {
    expect(evaluateClose(baseCtx({ scoreTier: "warm", coveredCount: 7 }))).toBeNull();
  });
});

describe("evaluateClose — prompt discipline (never nag)", () => {
  it("suppresses a re-prompt within 4 minutes of the last one", () => {
    const ctx = baseCtx({
      buyingSignals: 2,
      coveredCount: 8,
      closePromptedAt: NOW - 2 * 60_000, // prompted 2 minutes ago
    });
    expect(evaluateClose(ctx)).toBeNull();
    // boundary: 3:59 ago — still suppressed
    expect(
      evaluateClose({ ...ctx, closePromptedAt: NOW - (4 * 60_000 - 1_000) })
    ).toBeNull();
  });

  it("allows one re-prompt after 4 minutes when conditions strongly improved", () => {
    const ctx = baseCtx({
      buyingSignals: 1,
      coveredCount: 6,
      closePromptedAt: NOW - 5 * 60_000,
    });
    const prompt = evaluateClose(ctx);
    expect(prompt).not.toBeNull();
    expect(prompt!.urgency).toBe("now");
    expect(prompt!.reason).toContain("re-prompt");
  });

  it("re-prompt requires strong improvement — same-as-before conditions are not enough", () => {
    // First prompt fired on the warm/soon rule; nothing has improved since.
    const ctx = baseCtx({
      scoreTier: "warm",
      coveredCount: 8,
      closePromptedAt: NOW - 5 * 60_000,
    });
    expect(evaluateClose(ctx)).toBeNull();
  });

  it("re-prompt accepts hot+covered as strong improvement even without buying signals", () => {
    const ctx = baseCtx({
      scoreTier: "hot",
      coveredCount: 7,
      closePromptedAt: NOW - 5 * 60_000,
    });
    expect(evaluateClose(ctx)).not.toBeNull();
  });

  it("hard-caps at 2 prompts per call when the count is tracked", () => {
    const ctx = baseCtx({
      buyingSignals: 3,
      coveredCount: 10,
      scoreTier: "hot",
      closePromptedAt: NOW - 10 * 60_000,
      closePromptCount: 2,
    });
    expect(evaluateClose(ctx)).toBeNull();
  });
});

describe("evaluateClose — card copy constraints", () => {
  it("never promises case acceptance and never states legal conclusions", () => {
    const prompts = [
      evaluateClose(baseCtx({ buyingSignals: 1, coveredCount: 6 })),
      evaluateClose(baseCtx({ scoreTier: "hot", coveredCount: 8, elapsedMs: 7 * 60_000 })),
      evaluateClose(baseCtx({ scoreTier: "warm", coveredCount: 9 })),
    ];
    for (const p of prompts) {
      expect(p).not.toBeNull();
      const copy = `${p!.cardBody} ${p!.followUp}`.toLowerCase();
      expect(copy).not.toMatch(/we will take your case|you have a (strong|great|winning) case/);
      expect(copy).not.toMatch(/guarantee|you will win|we'?ll win/);
      expect(copy).not.toMatch(/accept your case/);
    }
  });
});

// ---------------------------------------------------------------------------
// isMotorVehicleIncident
// ---------------------------------------------------------------------------

describe("isMotorVehicleIncident", () => {
  it("matches EN motor-vehicle terms", () => {
    expect(isMotorVehicleIncident("car accident")).toBe(true);
    expect(isMotorVehicleIncident("auto collision")).toBe(true);
    expect(isMotorVehicleIncident("I was rear-ended on the 15")).toBe(true);
    expect(isMotorVehicleIncident("hit and run")).toBe(true);
    expect(isMotorVehicleIncident("truck crash")).toBe(true);
    expect(isMotorVehicleIncident("uber accident")).toBe(true);
    expect(isMotorVehicleIncident("lyft")).toBe(true);
    expect(isMotorVehicleIncident("motorcycle crash")).toBe(true);
  });

  it("matches ES motor-vehicle terms", () => {
    expect(isMotorVehicleIncident("accidente de carro")).toBe(true);
    expect(isMotorVehicleIncident("accidente")).toBe(true);
    expect(isMotorVehicleIncident("choque")).toBe(true);
    expect(isMotorVehicleIncident("camión")).toBe(true);
    expect(isMotorVehicleIncident("troca")).toBe(true);
    expect(isMotorVehicleIncident("motocicleta")).toBe(true);
  });

  it("does NOT match non-MVA incidents", () => {
    expect(isMotorVehicleIncident("slip and fall")).toBe(false);
    expect(isMotorVehicleIncident("work injury")).toBe(false);
    expect(isMotorVehicleIncident("dog bite")).toBe(false);
    // bare English "accident" is ambiguous (slip-and-falls are accidents too)
    expect(isMotorVehicleIncident("accident at work")).toBe(false);
    expect(isMotorVehicleIncident("")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// shouldPromptPassengers
// ---------------------------------------------------------------------------

describe("shouldPromptPassengers", () => {
  const base = {
    incidentTypeText: "car accident",
    passengerAsked: false,
    elapsedMs: 3 * 60_000,
    alreadyPrompted: false,
  };

  it("fires for MVA incidents after 2 minutes when not yet asked/prompted", () => {
    expect(shouldPromptPassengers(base)).toBe(true);
  });

  it("does not fire before 2 minutes", () => {
    expect(shouldPromptPassengers({ ...base, elapsedMs: 2 * 60_000 - 1_000 })).toBe(false);
  });

  it("never fires twice per call", () => {
    expect(shouldPromptPassengers({ ...base, alreadyPrompted: true })).toBe(false);
  });

  it("does not fire when passengers were already asked/covered", () => {
    expect(shouldPromptPassengers({ ...base, passengerAsked: true })).toBe(false);
  });

  it("does not fire for non-MVA incidents or unknown types", () => {
    expect(shouldPromptPassengers({ ...base, incidentTypeText: "slip and fall" })).toBe(false);
    expect(shouldPromptPassengers({ ...base, incidentTypeText: "" })).toBe(false);
  });

  it("fires for Spanish MVA descriptions", () => {
    expect(shouldPromptPassengers({ ...base, incidentTypeText: "accidente de carro" })).toBe(true);
  });
});
