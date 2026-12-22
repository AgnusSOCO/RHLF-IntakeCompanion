import { describe, it, expect } from "vitest";
import {
  classifyDisposition,
  type DispositionInput,
} from "../src/assist/disposition";

// ---------------------------------------------------------------------------
// Builders.
// ---------------------------------------------------------------------------

type Entry = { speaker: "caller" | "agent"; text: string; at?: number };

function t(speaker: "caller" | "agent", text: string): Entry {
  return { speaker, text };
}

function makeInput(partial: Partial<DispositionInput> = {}): DispositionInput {
  return {
    transcript: [],
    summary: null,
    conversion: { askEvents: [], buyingSignals: 0 },
    fields: {},
    flags: [],
    durationMs: 300_000,
    ...partial,
  };
}

/** A realistic six-turn intake middle — outcome language gets appended after. */
function intakeBody(): Entry[] {
  return [
    t("agent", "Thank you for calling Richard Harris, can I get your name please?"),
    t("caller", "Maria Garcia, I was rear-ended last week on Flamingo Road"),
    t("agent", "I'm so sorry to hear that, were you hurt?"),
    t("caller", "yes my back and neck really hurt, I went to the ER the same night"),
    t("agent", "Did the police come to the scene?"),
    t("caller", "yes there is a police report and the other driver got the ticket"),
  ];
}

const INTAKE_FIELDS = { caller_name: "Maria Garcia", incident_type: "rear-end collision" };

function wordCount(s: string): number {
  return s.split(/\s+/).filter((tok) => /[a-záéíóúñü0-9]/i.test(tok)).length;
}

// ---------------------------------------------------------------------------
// signed
// ---------------------------------------------------------------------------

describe("classifyDisposition — signed", () => {
  it("EN: retainer sent plus affirmative acceptance, high confidence", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I can send you the retainer right now by text — just sign when you get it"),
          t("caller", "yes, sounds good, I'll sign it right now"),
          t("agent", "Perfect, thank you for calling, have a great day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("signed");
    expect(result.confidence).toBe("high");
    expect(result.signals).toContain("retainer-offered");
    expect(result.signals).toContain("caller-accepted");
  });

  it("ES: contrato enviado más aceptación afirmativa", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Te envío el contrato ahora mismo por texto, ¿me confirmas cuando lo recibas?"),
          t("caller", "sí, ya lo firmo cuando llegue"),
          t("agent", "Perfecto, gracias por llamar, que tenga buen día"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("signed");
    expect(result.confidence).toBe("high");
  });

  it("fires on caller-side signing completion even without a caught offer", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Everything is in your email now, take a look"),
          t("caller", "okay I just signed it, what happens now"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("signed");
    expect(result.signals).toContain("caller-signed");
  });

  it("uses summary nextStep as retainer evidence with bare affirmative acceptance", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "so everything will be in your hands in a few minutes"),
          t("caller", "okay"),
        ],
        summary: {
          summary: "Intake complete; retainer sent by text.",
          fields: {},
          keyMoments: [],
          nextStep: { action: "Caller signs the retainer", owner: "caller", when: "today" },
        },
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("signed");
    expect(result.signals).toContain("retainer-nextstep");
  });

  it("beats callback language when both are present (precedence)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I'll call you tomorrow if it doesn't come through, but I can send you the retainer right now"),
          t("caller", "yes send it, I'll sign it"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("signed");
  });

  it("does NOT classify signed when the caller defers instead of accepting", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I can send you the retainer right now by text"),
          t("caller", "let me think about it and talk to my wife first"),
          t("agent", "Of course, take your time — thank you for calling, have a great day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("signed");
    expect(result.disposition).toBe("needs-followup");
    expect(result.signals).toContain("decision-deferred");
  });

  it("ES hesitation 'no estoy lista' is not acceptance (nested-affirmative guard)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "te envío el contrato ahora por texto"),
          t("caller", "no estoy lista todavía, necesito pensarlo"),
          t("agent", "claro, gracias por llamar"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("signed");
    expect(result.disposition).toBe("needs-followup");
  });
});

// ---------------------------------------------------------------------------
// consultation-booked
// ---------------------------------------------------------------------------

describe("classifyDisposition — consultation-booked", () => {
  it("EN: booking confirmation with date/time plus caller confirmation", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Your consultation is scheduled for Tuesday at 10 am with attorney Smith"),
          t("caller", "perfect, I'll be there"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
    expect(result.confidence).toBe("high");
    expect(result.signals).toContain("consult-booking-language");
    expect(result.signals).toContain("caller-confirmed-appointment");
  });

  it("ES: cita programada con confirmación del cliente", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Su cita queda programada para el martes a las diez con el abogado"),
          t("caller", "ahí estaré, gracias"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
  });

  it("an unaccepted scheduling OFFER is not a booking — it is needs-followup", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I can schedule your consultation whenever you're ready"),
          t("caller", "I'll think about it, not sure yet"),
          t("agent", "of course, thank you for calling"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("needs-followup");
  });

  it("an accepted scheduling offer IS a booking", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I can schedule your consultation for tomorrow at 10 am if you like"),
          t("caller", "yes please, that works"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
  });

  it("fires from a consult ask event alone at medium confidence", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: intakeBody(),
        conversion: { askEvents: [{ type: "consult", at: 1000 }], buyingSignals: 0 },
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
    expect(result.confidence).toBe("medium");
  });

  it("beats callback language when both are present (precedence)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Your consultation is scheduled for Tuesday at 3 pm, and if anything changes we'll call you back"),
          t("caller", "perfect, I'll be there"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
  });
});

// ---------------------------------------------------------------------------
// callback-scheduled
// ---------------------------------------------------------------------------

describe("classifyDisposition — callback-scheduled", () => {
  it("EN: explicit callback commitment with time plus agreement", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "The attorney needs to review one thing — I'll call you tomorrow at 2 pm with an answer"),
          t("caller", "okay, sounds good"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("callback-scheduled");
    expect(result.confidence).toBe("high");
    expect(result.signals).toContain("callback-commitment");
  });

  it("ES: compromiso de llamada con hora y aceptación", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "El abogado tiene que revisar algo — le llamo mañana a las dos con la respuesta"),
          t("caller", "está bien, gracias"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("callback-scheduled");
  });

  it("caller-initiated 'you can call me back' is not an agent commitment", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("caller", "you can call me back tomorrow if you need more info"),
          t("agent", "thank you, have a great day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("callback-scheduled");
  });

  it("fires from nextStep callback alone at medium confidence", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: intakeBody(),
        summary: {
          summary: "Intake done; attorney review pending.",
          fields: {},
          keyMoments: [],
          nextStep: { action: "Agent will call the caller back tomorrow", owner: "agent", when: "tomorrow" },
        },
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("callback-scheduled");
    expect(result.confidence).toBe("medium");
  });
});

// ---------------------------------------------------------------------------
// existing-client
// ---------------------------------------------------------------------------

describe("classifyDisposition — existing-client", () => {
  it("EN: caller references their case manager early", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "hi, this is Rosa — I haven't heard from my case manager in weeks"),
          t("agent", "Let me look into that for you"),
          t("caller", "I just want an update on my case"),
          t("agent", "I understand, let me check the file"),
          t("caller", "thank you"),
          t("agent", "We'll call you back tomorrow with an update, have a good day"),
        ],
        durationMs: 240_000,
      }),
    );
    expect(result.disposition).toBe("existing-client");
    // callback-shaped service language must not steal the label
    expect(result.disposition).not.toBe("callback-scheduled");
  });

  it("ES: cliente existente llamando sobre su caso", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "buenas, ya soy cliente, llamo sobre mi caso"),
          t("agent", "claro, déjeme revisar su expediente"),
          t("caller", "quiero saber el estatus de mi caso"),
          t("agent", "un momento por favor"),
          t("caller", "gracias"),
          t("agent", "que tenga buen día"),
        ],
        durationMs: 200_000,
      }),
    );
    expect(result.disposition).toBe("existing-client");
  });

  it("does NOT fire on new leads who say 'my case' only late in the call", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Your consultation is scheduled for Tuesday at 10 am"),
          t("caller", "perfect, so what happens with my case now — I'll be there right?"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
  });
});

// ---------------------------------------------------------------------------
// not-qualified / declined-with-care
// ---------------------------------------------------------------------------

describe("classifyDisposition — declines", () => {
  it("EN: explicit decline reasoning is not-qualified", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Unfortunately we don't handle divorce cases, I'm so sorry"),
          t("caller", "oh okay, I understand"),
          t("agent", "Thank you for calling though, have a good day"),
        ],
        durationMs: 300_000,
      }),
    );
    expect(result.disposition).toBe("not-qualified");
    expect(result.signals).toContain("decline-language");
    expect(result.signals).not.toContain("referral-language");
  });

  it("ES: rechazo explícito sin referencia es not-qualified", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "Lamentablemente no manejamos casos de inmigración, lo siento mucho"),
          t("caller", "ah okay, gracias de todos modos"),
          t("agent", "que tenga buen día"),
        ],
        durationMs: 300_000,
      }),
    );
    expect(result.disposition).toBe("not-qualified");
  });

  it("decline plus referral is declined-with-care, not not-qualified (precedence)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "That's outside our practice area, but we can refer you to another firm that handles those cases"),
          t("caller", "okay, I appreciate that"),
          t("agent", "Thank you for calling, take care"),
        ],
        durationMs: 300_000,
      }),
    );
    expect(result.disposition).toBe("declined-with-care");
    expect(result.signals).toContain("decline-language");
    expect(result.signals).toContain("referral-language");
  });

  it("ES: rechazo con referencia es declined-with-care", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "No podemos ayudarle con eso, pero te podemos referir con una firma que sí maneja esos casos"),
          t("caller", "está bien, muchas gracias"),
          t("agent", "que le vaya bien, adiós"),
        ],
        durationMs: 300_000,
      }),
    );
    expect(result.disposition).toBe("declined-with-care");
  });

  it("a mid-call decline beats needs-followup even with substantial intake", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I'm sorry but we don't handle workplace injuries of that kind"),
          t("caller", "oh, okay"),
          t("agent", "thank you for calling though, have a good day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("not-qualified");
  });

  it("a signed outcome beats an earlier partial-scope decline (precedence)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "the workers comp part is not something we handle, but the accident itself we can take"),
          t("agent", "I can send you the retainer right now"),
          t("caller", "yes, I'll sign it"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("signed");
  });
});

// ---------------------------------------------------------------------------
// spam-or-wrong-number
// ---------------------------------------------------------------------------

describe("classifyDisposition — spam-or-wrong-number", () => {
  it("wrong-number phrase on a short call", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "hello?"),
          t("agent", "Hi, this is Richard Harris Law Firm, how can I help you?"),
          t("caller", "you have the wrong number"),
        ],
        durationMs: 20_000,
      }),
    );
    expect(result.disposition).toBe("spam-or-wrong-number");
    expect(result.signals).toContain("wrong-number");
  });

  it("very short call with no intake content even without the phrase", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [t("caller", "hello?"), t("agent", "hi, Richard Harris Law Firm")],
        durationMs: 12_000,
      }),
    );
    expect(result.disposition).toBe("spam-or-wrong-number");
  });

  it("wrong-number phrases do not override a substantive intake", () => {
    // A confused start that turns into a real intake must not be spam.
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "hello? is this the wrong number? I was trying to reach a law firm"),
          ...intakeBody(),
          t("agent", "I'll call you tomorrow at 2 pm with the attorney's answer"),
          t("caller", "okay, sounds good"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("spam-or-wrong-number");
  });
});

// ---------------------------------------------------------------------------
// needs-followup — THE money category
// ---------------------------------------------------------------------------

describe("classifyDisposition — needs-followup", () => {
  it("substantial intake with a clean close but no commitment", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("caller", "so what do you think, do I have something here?"),
          t("agent", "The attorney reviews every case — thank you for calling, have a great day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("needs-followup");
    expect(result.confidence).toBe("high");
    expect(result.signals).toContain("substantial-intake");
    expect(result.signals).toContain("no-commitment-secured");
  });

  it("caller defers the decision — classic nurture lead", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("caller", "I need to think about it, honestly I'm not sure yet"),
          t("agent", "Of course, no pressure at all — thank you for calling"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("needs-followup");
    expect(result.signals).toContain("decision-deferred");
  });

  it("do-not-contact vetoes needs-followup even with substantial intake (TCPA)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("caller", "honestly stop calling me about this, I'm not interested"),
          t("agent", "I understand, I'm sorry"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("needs-followup");
    expect(result.signals).toContain("do-not-contact");
  });
});

// ---------------------------------------------------------------------------
// dropped-unknown / incomplete
// ---------------------------------------------------------------------------

describe("classifyDisposition — dropped-unknown and incomplete", () => {
  it("caller vanishes mid-intake — agent left talking into the void", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("agent", "Thank you for calling Richard Harris, how can I help?"),
          t("caller", "yeah I was in a car accident last Tuesday on the freeway"),
          t("agent", "I'm sorry to hear that — were you injured?"),
          t("caller", "my neck has been really sore since the crash honestly"),
          t("agent", "And did you seek medical attention?"),
          t("agent", "hello? are you there?"),
        ],
        durationMs: 150_000,
      }),
    );
    expect(result.disposition).toBe("dropped-unknown");
    expect(result.signals).toContain("drop-signature");
  });

  it("short-middle call with no resolution language and no drop phrases", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "yeah hi, I had a question about something"),
          t("agent", "sure, go ahead"),
          t("caller", "well it's kind of complicated"),
          t("agent", "take your time"),
        ],
        durationMs: 100_000,
      }),
    );
    expect(result.disposition).toBe("dropped-unknown");
  });

  it("empty record is incomplete at low confidence", () => {
    const result = classifyDisposition(makeInput({ durationMs: 300_000 }));
    expect(result.disposition).toBe("incomplete");
    expect(result.confidence).toBe("low");
  });
});

// ---------------------------------------------------------------------------
// Confidence + output invariants
// ---------------------------------------------------------------------------

describe("classifyDisposition — confidence and invariants", () => {
  it("single independent signal yields medium confidence", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: intakeBody(),
        conversion: { askEvents: [{ type: "callback", at: 500 }], buyingSignals: 0 },
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("callback-scheduled");
    expect(result.confidence).toBe("medium");
  });

  it("anti-close insurance advice never produces a phantom signed", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "the insurance company will send you paperwork — don't sign anything until we review it"),
          t("caller", "okay, I won't sign anything they send"),
          t("agent", "thank you for calling, have a great day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("needs-followup");
    expect(result.disposition).not.toBe("signed");
  });

  it("ES insurance warning never produces a phantom signed either", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "el seguro le puede enviar un contrato, no firme nada todavía"),
          t("caller", "está bien, no firmo nada"),
          t("agent", "gracias por llamar, adiós"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("signed");
  });

  it("informational 'the consultation is free' is not a booking", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "the consultation is completely free, no obligation"),
          t("caller", "okay, I need to think about it"),
          t("agent", "of course, thank you for calling"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("needs-followup");
    expect(result.disposition).not.toBe("consultation-booked");
  });

  it("the ES outbound opener 'le llamo porque' is not a callback commitment", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("agent", "hola, le llamo porque recibimos su solicitud en línea"),
          ...intakeBody(),
          t("agent", "gracias por llamar, que tenga buen día"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("callback-scheduled");
  });

  it("a bare 'hello' greeting at the start is not a drop signature", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "hi"),
          t("agent", "hello"),
          t("caller", "yes"),
          t("agent", "how can I help"),
        ],
        durationMs: 600_000,
      }),
    );
    expect(result.signals).not.toContain("drop-signature");
    expect(result.disposition).toBe("incomplete");
  });

  it("substantial intake that drops mid-call is STILL needs-followup (money category)", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "and what hospital did you go to?"),
          t("agent", "hello? are you still there?"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 360_000,
      }),
    );
    expect(result.disposition).toBe("needs-followup");
    // the drop evidence is preserved for analytics even though it doesn't win
    expect(result.signals).toContain("drop-signature");
  });

  it("do-not-contact detected via flags array alone", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          ...intakeBody(),
          t("caller", "whatever, I'm done with this"),
          t("agent", "I understand"),
        ],
        fields: INTAKE_FIELDS,
        flags: [{ label: "Caller asked not to be contacted", severity: "alert" }],
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).not.toBe("needs-followup");
    expect(result.signals).toContain("do-not-contact");
  });

  it("new accident of an existing client can still book a consultation", () => {
    const result = classifyDisposition(
      makeInput({
        transcript: [
          t("caller", "hi, I'm calling about my case — I was in a NEW accident yesterday"),
          t("agent", "oh no — a new accident? let me take the details"),
          ...intakeBody(),
          t("agent", "your consultation is scheduled for tomorrow at 9 am"),
          t("caller", "perfect, I'll be there"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    );
    expect(result.disposition).toBe("consultation-booked");
  });

  it("reasons are at most 3 and each at most 12 words, across scenarios", () => {
    const scenarios: DispositionInput[] = [
      makeInput({
        transcript: [
          ...intakeBody(),
          t("agent", "I can send you the retainer right now"),
          t("caller", "yes, I'll sign it"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
      makeInput({
        transcript: [
          t("caller", "hello?"),
          t("agent", "hi, Richard Harris"),
          t("caller", "you have the wrong number"),
        ],
        durationMs: 15_000,
      }),
      makeInput({ durationMs: 300_000 }),
      makeInput({
        transcript: [
          ...intakeBody(),
          t("caller", "let me think about it"),
          t("agent", "of course, thank you for calling, have a great day"),
        ],
        fields: INTAKE_FIELDS,
        durationMs: 480_000,
      }),
    ];
    for (const input of scenarios) {
      const result = classifyDisposition(input);
      expect(result.reasons.length).toBeLessThanOrEqual(3);
      expect(result.reasons.length).toBeGreaterThan(0);
      for (const reason of result.reasons) {
        expect(wordCount(reason)).toBeLessThanOrEqual(12);
      }
      expect(result.signals.length).toBeGreaterThan(0);
    }
  });
});
