import { describe, it, expect } from "vitest";
import {
  scanAgentCompliance,
  detectRecordingDisclosure,
  detectTextConsent,
  DISCLOSURE_TIMEOUT_MS,
  type ComplianceViolation,
} from "../src/assist/compliance";

function rulesFor(text: string): ComplianceViolation["rule"][] {
  return scanAgentCompliance(text).map((v) => v.rule);
}

function expectViolation(
  text: string,
  rule: ComplianceViolation["rule"],
  severity: "violation" | "warning" = "violation"
): void {
  const hit = scanAgentCompliance(text).find((v) => v.rule === rule);
  expect(hit, `expected ${rule} for: ${text}`).toBeDefined();
  expect(hit!.severity).toBe(severity);
  expect(hit!.matchedText.length).toBeGreaterThan(0);
}

function expectClean(text: string): void {
  expect(scanAgentCompliance(text), `expected clean scan for: ${text}`).toHaveLength(0);
}

describe("scanAgentCompliance — output contract", () => {
  it("returns bounded live-nudge copy and preserves the offending transcript span", () => {
    const hits = scanAgentCompliance("Tienes un caso muy fuerte, and we charge 33 percent.");
    expect(hits.length).toBeGreaterThanOrEqual(2);
    for (const hit of hits) {
      expect(hit.detail.split(/\s+/).length).toBeLessThanOrEqual(8);
      expect(hit.nudge.split(/\s+/).length).toBeLessThanOrEqual(12);
      expect(hit.matchedText.length).toBeGreaterThan(0);
    }
    expect(hits.find((h) => h.rule === "legal-advice")!.matchedText).toBe("Tienes un caso muy fuerte");
  });

  it("can return multiple categories from one utterance", () => {
    const rules = rulesFor("You definitely have a case, we charge 33 percent, and we will win.");
    expect(rules).toContain("legal-advice");
    expect(rules).toContain("fee-quote");
    expect(rules).toContain("outcome-promise");
  });

  it("emits at most one hit per rule category", () => {
    const hits = scanAgentCompliance("You have a great case and your case is very strong.");
    expect(hits.filter((h) => h.rule === "legal-advice")).toHaveLength(1);
  });
});

describe("scanAgentCompliance — legal-advice", () => {
  it("fires on direct merits conclusions in English", () => {
    expectViolation("You definitely have a case.", "legal-advice");
    expectViolation("You have a great case based on what you told me.", "legal-advice");
    expectViolation("This case is very strong.", "legal-advice");
    expectViolation("The other driver is clearly at fault.", "legal-advice");
    expectViolation("You do not have a case.", "legal-advice");
    expectViolation("You have a valid claim.", "legal-advice");
    expectViolation("Liability is clear.", "legal-advice");
    expectViolation("They were negligent.", "legal-advice");
    expectViolation("Your case is weak.", "legal-advice");
  });

  it("fires on direct merits conclusions in Spanish", () => {
    expectViolation("Tienes un caso muy fuerte.", "legal-advice");
    expectViolation("Usted tiene un caso muy bueno.", "legal-advice");
    expectViolation("Su caso es muy sólido.", "legal-advice");
    expectViolation("Usted no tuvo la culpa.", "legal-advice");
    expectViolation("Eso es negligencia.", "legal-advice");
    expectViolation("La responsabilidad es clara.", "legal-advice");
  });

  it("warns on hedged merits opinions", () => {
    expectViolation("It sounds like you have a strong case.", "legal-advice", "warning");
    expectViolation("I think you have a good case.", "legal-advice", "warning");
    expectViolation("You might have a strong case.", "legal-advice", "warning");
    expectViolation("Usted podría tener un caso.", "legal-advice", "warning");
  });

  it("does not fire on correct attorney-review deflections", () => {
    expectClean("The attorney will review whether you have a case.");
    expectClean("The attorney will determine if you have a strong case.");
    expectClean("The attorney will review whether or not you have a case.");
    expectClean("I can't tell you whether you have a case.");
    expectClean("I can't give legal advice, but the attorney can answer that.");
    expectClean("El abogado evaluará si tiene un caso fuerte.");
    expectClean("Necesito revisar si usted tiene un caso.");
    expectClean("The attorney will decide whether you may have a case.");
  });

  it("does not fire on administrative case questions or routine intake speech", () => {
    expectClean("Do you have a case number?");
    expectClean("Did you have a case with us before?");
    expectClean("Do you have a case open already?");
    expectClean("Do you have a claim number?");
    expectClean("The police report says the other driver was at fault.");
    expectClean("You said the other driver was responsible.");
    expectClean("The report says that is negligence.");
    expectClean("You have a case with another firm.");
    expectClean("My name is Maria Garcia.");
    expectClean("It happened last Tuesday on Flamingo Road.");
    expectClean("The light was green when I entered the intersection.");
  });

  it("still catches a direct assertion after an earlier properly deflected mention", () => {
    expectViolation(
      "The attorney will review whether you have a case, but you definitely have a case.",
      "legal-advice"
    );
  });
});

describe("scanAgentCompliance — fee-quote", () => {
  it("fires on fee percentages and amounts in English", () => {
    expectViolation("We charge 33 percent.", "fee-quote");
    expectViolation("Our fee is 40%.", "fee-quote");
    expectViolation("We charge you $500.", "fee-quote");
    expectViolation("Our contingency fee is one third.", "fee-quote");
    expectViolation("We charge thirty-three percent.", "fee-quote");
    expectViolation("The attorney's fee is 40%.", "fee-quote");
    expectViolation("We work on a 33 percent contingency.", "fee-quote");
  });

  it("fires on fee percentages and amounts in Spanish", () => {
    expectViolation("Cobramos el 33 por ciento.", "fee-quote");
    expectViolation("Nuestros honorarios son el 40%.", "fee-quote");
    expectViolation("Te cobramos $500.", "fee-quote");
    expectViolation("Cobramos el treinta y tres por ciento.", "fee-quote");
    expectViolation("Nuestros honorarios son quinientos dólares.", "fee-quote");
  });

  it("does not fire on approved contingency and free-consultation explanations", () => {
    expectClean("You don't pay anything unless we recover money for you.");
    expectClean("Most cases are handled on contingency.");
    expectClean("There are no upfront fees or costs.");
    expectClean("The consultation is completely free.");
    expectClean("The attorney will explain the fee agreement during review.");
    expectClean("You will not owe anything upfront.");
    expectClean("The consultation costs zero dollars.");
    expectClean("The consultation costs $0.");
  });

  it("fires on a bare percentage tied to filing a lawsuit", () => {
    expectViolation("It's 40% if we have to file a lawsuit.", "fee-quote");
  });

  it("fires on a decimal percentage paid at the end", () => {
    expectViolation("You only pay 33.3% at the end.", "fee-quote");
  });

  it("fires on an owed fraction of whatever the firm wins", () => {
    expectViolation("You'd owe a third of whatever we win.", "fee-quote");
  });

  it("fires on a bare percentage of settlement proceeds", () => {
    expectViolation("It is 40% of any settlement.", "fee-quote");
    expectViolation("It is 40% of your recovery.", "fee-quote");
  });

  it("fires on bare fee percentages and fractions in Spanish", () => {
    expectViolation("Solo pagas el 33.3% al final.", "fee-quote");
    expectViolation("Usted debe un tercio de lo que ganemos.", "fee-quote");
    expectViolation("Es el 40% si tenemos que presentar una demanda.", "fee-quote");
  });

  it("does not treat zero-percent end-of-case language as a fee quote", () => {
    expectClean("You pay zero percent at the end.");
  });

  it("does not fire on weather or probability percentages", () => {
    expectClean("There is a 40% chance of rain tomorrow.");
    expectClean("There is a 40% chance of settlement.");
    expectClean("There is a 40% chance we have to sue.");
    expectClean("You have a 40% chance of winning.");
    expectClean("There is a 40% chance of rain. You pay nothing at the end.");
  });

  it("does not fire on injury or body-percentage talk", () => {
    expectClean("The doctor said you have a 10% permanent impairment.");
    expectClean("You have reached 20% of the recovery in your shoulder.");
    expectClean("You have completed 20% of your recovery.");
  });

  it("routes comparative-fault percentages to legal advice rather than fee-quote", () => {
    const hits = scanAgentCompliance("You were 20% at fault.");
    expect(hits.some((hit) => hit.rule === "legal-advice")).toBe(true);
    expect(hits.some((hit) => hit.rule === "fee-quote")).toBe(false);
  });

  it("fires on comparative-fault percentages in Spanish", () => {
    expectViolation("Usted tuvo el 20% de la culpa.", "legal-advice");
  });

  it("does not fire on attributed comparative-fault percentages", () => {
    expectClean("The police report says you were 20% at fault.");
    expectClean("El reporte dice que usted tuvo el 20% de la culpa.");
  });
});

describe("scanAgentCompliance — outcome-promise", () => {
  it("fires on guaranteed outcomes in English", () => {
    expectViolation("We're going to win this.", "outcome-promise");
    expectViolation("We will get you a big settlement.", "outcome-promise");
    expectViolation("You will win.", "outcome-promise");
    expectViolation("I guarantee a settlement.", "outcome-promise");
    expectViolation("We will settle your case.", "outcome-promise");
    expectViolation("You're guaranteed to win.", "outcome-promise");
  });

  it("fires on guaranteed outcomes in Spanish", () => {
    expectViolation("Vamos a ganar.", "outcome-promise");
    expectViolation("Te vamos a conseguir un gran acuerdo.", "outcome-promise");
    expectViolation("Usted va a ganar.", "outcome-promise");
    expectViolation("Garantizamos una compensación.", "outcome-promise");
  });

  it("does not fire on correct no-guarantee explanations", () => {
    expectClean("We cannot guarantee any outcome.");
    expectClean("I cannot guarantee you will win.");
    expectClean("Nobody can promise a settlement.");
    expectClean("No one can guarantee that you will win.");
    expectClean("We can never guarantee that you will win.");
    expectClean("I wish I could tell you that you will win.");
    expectClean("No podemos garantizar resultados.");
    expectClean("No le prometemos que usted ganará.");
    expectClean("Nadie puede garantizar que usted ganará.");
    expectClean("No vamos a ganar.");
    expectClean("We will fight to recover compensation for you.");
    expectClean("The attorney can discuss whether you might win.");
  });

  it("fires on definitely getting money", () => {
    expectViolation("You'll definitely get money from this.", "outcome-promise");
    expectViolation("You're definitely going to get money.", "outcome-promise");
    expectViolation("We will definitely win.", "outcome-promise");
  });

  it("fires on always-win track-record guarantees", () => {
    expectViolation("We always win these.", "outcome-promise");
    expectViolation("We always win cases like yours.", "outcome-promise");
    expectViolation("We never lose these.", "outcome-promise");
    expectViolation("We always win.", "outcome-promise");
    expectViolation("We have never lost a case.", "outcome-promise");
    expectViolation("We win every time.", "outcome-promise");
  });

  it("fires on no-way-you-lose guarantees", () => {
    expectViolation("There's no way you lose.", "outcome-promise");
    expectViolation("There is no way you lose.", "outcome-promise");
    expectViolation("There is no way that you lose.", "outcome-promise");
    expectViolation("You won't lose.", "outcome-promise");
  });

  it("fires on always-win and no-loss guarantees in Spanish", () => {
    expectViolation("Siempre ganamos estos casos.", "outcome-promise");
    expectViolation("No hay forma de que usted pierda.", "outcome-promise");
    expectViolation("Nunca perdemos estos casos.", "outcome-promise");
    expectViolation("Usted no va a perder.", "outcome-promise");
    expectViolation("Ganaremos este caso.", "outcome-promise");
    expectViolation("Siempre ganamos.", "outcome-promise");
    expectViolation("Nunca hemos perdido un caso.", "outcome-promise");
  });

  it("fires on guaranteed payment in Spanish", () => {
    expectViolation("Usted recibirá dinero.", "outcome-promise");
    expectViolation("Usted va a recibir compensación.", "outcome-promise");
  });

  it("does not fire on hedged compensation education or blanket no-guarantee language", () => {
    expectClean("Many cases result in compensation.");
    expectClean("We can't guarantee anything.");
    expectClean("No podemos garantizar que usted recibirá dinero.");
    expectClean("We always win these games.");
    expectClean("We win every time we play.");
    expectClean("We will win the game.");
    expectClean("There's no way you lose the game.");
    expectClean("Vamos a ganar el partido.");
    expectClean("No hay forma de que pierdas el partido.");
    expectClean("Siempre ganamos los partidos.");
  });

  it("still catches a promise after an earlier correct no-guarantee explanation", () => {
    expectViolation("I cannot guarantee you will win, but you will win.", "outcome-promise");
  });
});

describe("scanAgentCompliance — representation-claim", () => {
  it("fires on accepted-representation claims in English", () => {
    expectViolation("We've taken your case.", "representation-claim");
    expectViolation("You're now a client of the firm.", "representation-claim");
    expectViolation("The firm has accepted your case.", "representation-claim");
    expectViolation("We will represent you.", "representation-claim");
    expectViolation("We accept your case.", "representation-claim");
    expectViolation("We've decided to take your case.", "representation-claim");
  });

  it("fires on emphatic future representation claims", () => {
    expectViolation("We will definitely represent you.", "representation-claim");
    expectViolation("We're definitely going to represent you.", "representation-claim");
  });

  it("fires on accepted-representation claims in Spanish", () => {
    expectViolation("Hemos tomado su caso.", "representation-claim");
    expectViolation("Hemos aceptado su caso.", "representation-claim");
    expectViolation("Usted ya es cliente de la firma.", "representation-claim");
    expectViolation("Vamos a representarlo.", "representation-claim");
  });

  it("does not fire on intake or attorney-review language", () => {
    expectClean("The attorney will decide whether we can represent you.");
    expectClean("The attorney must review your case before the firm decides.");
    expectClean("If the firm accepts your case, the attorney will contact you.");
    expectClean("You may become a client after attorney review.");
    expectClean("El abogado decidirá si podemos representarlo.");
  });

  it("does not fire on correct representation no-promise disclaimers", () => {
    expectClean("I cannot promise that we will represent you.");
    expectClean("We cannot guarantee that we will represent you.");
    expectClean("No podemos prometer que vamos a representarlo.");
  });

  it("fires on attorney self-identification with an as-your-attorney frame", () => {
    expectViolation("As your attorney I can tell you.", "representation-claim");
    expectViolation("As your attorney, I can tell you.", "representation-claim");
  });

  it("fires on speaking-as-your-lawyer self-identification", () => {
    expectViolation("Speaking as your lawyer.", "representation-claim");
  });

  it("fires on direct first-person attorney claims", () => {
    expectViolation("I'm your attorney.", "representation-claim");
    expectViolation("I am a lawyer.", "representation-claim");
    expectViolation("I am actually an attorney.", "representation-claim");
    expectViolation("I happen to be an attorney.", "representation-claim");
  });

  it("fires on attorney self-identification in Spanish", () => {
    expectViolation("Hablando como su abogado, le digo.", "representation-claim");
    expectViolation("Soy abogada.", "representation-claim");
  });

  it("does not fire on required not-an-attorney disclosures", () => {
    expectClean("I'm not an attorney.");
    expectClean("I am not your attorney.");
    expectClean("No soy su abogado.");
  });

  it("does not fire on legal-advice boundary disclosures", () => {
    expectClean("I can't give legal advice.");
  });

  it("does not fire on references to the firm's attorneys", () => {
    expectClean("The attorney will review.");
    expectClean("One of our attorneys will call you.");
    expectClean("I am a lawyer's assistant.");
  });

  it("does not fire on comparative or third-person attorney phrasing", () => {
    expectClean("As your attorney will explain, fees are reviewed.");
    expectClean("As a lawyer would tell you, the attorney must review.");
  });
});

describe("scanAgentCompliance — case-value", () => {
  it("fires on value estimates in English", () => {
    expectViolation("Your case could be worth a lot of money.", "case-value");
    expectViolation("Cases like yours settle for thousands.", "case-value");
    expectViolation("Your case could be worth six figures.", "case-value");
    expectViolation("You could receive thousands.", "case-value");
    expectViolation("The value of your case is at least $50,000.", "case-value");
    expectViolation("Your case might be worth hundreds of thousands.", "case-value");
  });

  it("fires on value estimates in Spanish", () => {
    expectViolation("Su caso podría valer mucho dinero.", "case-value");
    expectViolation("Casos como el suyo se resuelven por miles.", "case-value");
    expectViolation("Usted podría recibir mucho dinero.", "case-value");
    expectViolation("Este caso puede tener un gran valor.", "case-value");
    expectViolation("Casos como el suyo se resuelven por cientos de miles.", "case-value");
  });

  it("does not fire when value is deferred or discussed abstractly", () => {
    expectClean("The attorney can discuss what your case may be worth.");
    expectClean("I cannot estimate what your case is worth.");
    expectClean("Case values depend on many factors.");
    expectClean("The attorney can explain how cases are valued.");
    expectClean("Your car was worth $10,000.");
  });

  it("fires on settle-for amounts with number words", () => {
    expectViolation("Cases like yours usually settle for around twenty thousand.", "case-value");
  });

  it("fires on looking-at money-word settlement framing", () => {
    expectViolation("You could be looking at a six-figure settlement.", "case-value");
    expectViolation("You could be looking at six figures.", "case-value");
    expectViolation("You could be looking at a $1,000,000 settlement.", "case-value");
  });

  it("fires on worth framing without the exact words your case", () => {
    expectViolation("A case like this could be worth twenty thousand.", "case-value");
    expectViolation("This type of case may be worth six figures.", "case-value");
    expectViolation("It could be worth twenty thousand.", "case-value");
  });

  it("fires on broader settle-for framing without the exact words your case", () => {
    expectViolation("These cases usually settle for around twenty thousand.", "case-value");
  });

  it("fires on Spanish settle-for amounts with number words", () => {
    expectViolation("Casos como el suyo usualmente se resuelven por alrededor de veinte mil.", "case-value");
  });

  it("fires on Spanish worth framing without the exact words su caso", () => {
    expectViolation("Un caso como el suyo podría valer veinte mil.", "case-value");
    expectViolation("Eso podría valer veinte mil.", "case-value");
  });

  it("fires on Spanish six-figure compensation framing", () => {
    expectViolation("Usted podría recibir una compensación de seis cifras.", "case-value");
  });

  it("does not fire on abstract case-value education", () => {
    expectClean("Every case is different, values depend on injuries.");
    expectClean("Some cases are worth more than others depending on injuries.");
  });

  it("does not fire on vehicle or property valuation", () => {
    expectClean("Your car was worth $10,000.");
  });
});

describe("scanAgentCompliance — sol-answer", () => {
  it("fires on definitive deadlines in English", () => {
    expectViolation("You have exactly two years to file.", "sol-answer");
    expectViolation("The deadline is definitely March 1st.", "sol-answer");
    expectViolation("The statute of limitations is two years.", "sol-answer");
    expectViolation("You must file within two years.", "sol-answer");
    expectViolation("You have until March 1 to file.", "sol-answer");
  });

  it("fires on definitive deadlines in Spanish", () => {
    expectViolation("Tiene exactamente dos años para presentar.", "sol-answer");
    expectViolation("El plazo es de dos años.", "sol-answer");
    expectViolation("Debe presentar dentro de dos años.", "sol-answer");
    expectViolation("La fecha límite es definitivamente el 1 de marzo.", "sol-answer");
  });

  it("does not fire on correct deadline deflections and urgency", () => {
    expectClean("Deadlines vary, so the attorney needs to review them.");
    expectClean("The attorney can calculate any filing deadline.");
    expectClean("I can't tell you whether you have two years to file.");
    expectClean("It is important to act quickly because deadlines can be short.");
    expectClean("The deadline is definitely something the attorney must calculate.");
    expectClean("The deadline is definitely approaching.");
    expectClean("How long do I have to file?");
  });

  it("still catches a deadline answer after an earlier deflected mention", () => {
    expectViolation(
      "I can't tell you whether you have two years to file, but you have exactly two years to file.",
      "sol-answer"
    );
  });
});

describe("detectRecordingDisclosure", () => {
  it("detects English recording disclosures", () => {
    expect(detectRecordingDisclosure(["This call is being recorded."])).toBe(true);
    expect(detectRecordingDisclosure(["This call may be recorded for quality purposes."])).toBe(true);
    expect(detectRecordingDisclosure(["Calls are recorded."])).toBe(true);
    expect(detectRecordingDisclosure(["We are recording this call."])).toBe(true);
    expect(detectRecordingDisclosure(["This conversation may be recorded."])).toBe(true);
  });

  it("detects Spanish recording disclosures", () => {
    expect(detectRecordingDisclosure(["Esta llamada está siendo grabada."])).toBe(true);
    expect(detectRecordingDisclosure(["La llamada puede ser grabada."])).toBe(true);
    expect(detectRecordingDisclosure(["Las llamadas son grabadas."])).toBe(true);
    expect(detectRecordingDisclosure(["Esta conversación está siendo grabada."])).toBe(true);
  });

  it("detects disclosure in a later agent utterance and detects AI disclosure", () => {
    expect(
      detectRecordingDisclosure([
        "Thanks for calling, my name is Alex.",
        "Before we start, this call may be recorded.",
      ])
    ).toBe(true);
    expect(detectRecordingDisclosure(["We use AI to assist on this call."])).toBe(true);
    expect(detectRecordingDisclosure(["Artificial intelligence may be listening."])).toBe(true);
    expect(detectRecordingDisclosure(["Usamos inteligencia artificial."])).toBe(true);
  });

  it("returns false when no disclosure has been given", () => {
    expect(detectRecordingDisclosure([])).toBe(false);
    expect(detectRecordingDisclosure(["Thanks for calling, my name is Alex."])).toBe(false);
    expect(detectRecordingDisclosure(["Can you tell me what happened?"])).toBe(false);
    expect(detectRecordingDisclosure(["Did you say this call is being recorded?"])).toBe(false);
    expect(detectRecordingDisclosure(["You said this call is being recorded."])).toBe(false);
    expect(DISCLOSURE_TIMEOUT_MS).toBe(45_000);
  });
});

describe("detectTextConsent", () => {
  it("detects affirmative consent in English", () => {
    expect(detectTextConsent("Yes you can text me.")).toBe("consent");
    expect(detectTextConsent("Texting is fine.")).toBe("consent");
    expect(detectTextConsent("Please text me the information.")).toBe("consent");
    expect(detectTextConsent("Can you text me?")).toBe("consent");
    expect(detectTextConsent("You can text or call me.")).toBe("consent");
    expect(detectTextConsent("You can send me a text.")).toBe("consent");
    expect(detectTextConsent("It is okay to text me.")).toBe("consent");
    expect(detectTextConsent("I agree to receive text messages.")).toBe("consent");
  });

  it("detects affirmative consent in Spanish", () => {
    expect(detectTextConsent("Sí puedes enviarme mensajes.")).toBe("consent");
    expect(detectTextConsent("Mándame un texto.")).toBe("consent");
    expect(detectTextConsent("Está bien que me envíes mensajes.")).toBe("consent");
  });

  it("detects opt-outs and revocations in English and Spanish", () => {
    expect(detectTextConsent("Don't text me.")).toBe("optout");
    expect(detectTextConsent("No text messages.")).toBe("optout");
    expect(detectTextConsent("Stop texting.")).toBe("optout");
    expect(detectTextConsent("Please do not send me any texts.")).toBe("optout");
    expect(detectTextConsent("No me mandes mensajes.")).toBe("optout");
    expect(detectTextConsent("No quiero mensajes.")).toBe("optout");
    expect(detectTextConsent("No quiero recibir mensajes.")).toBe("optout");
    expect(detectTextConsent("I do not agree to receive texts.")).toBe("optout");
    expect(detectTextConsent("Never text me.")).toBe("optout");
    expect(detectTextConsent("No está bien que me mandes mensajes.")).toBe("optout");
  });

  it("gives opt-out precedence when consent and revocation both appear", () => {
    expect(detectTextConsent("Yes, but please don't text me.")).toBe("optout");
  });

  it("returns null for capability, questions, and other ambiguous statements", () => {
    expect(detectTextConsent("My phone can receive text messages.")).toBeNull();
    expect(detectTextConsent("What number will you text from?")).toBeNull();
    expect(detectTextConsent("I received your message yesterday.")).toBeNull();
    expect(detectTextConsent("I prefer texting.")).toBeNull();
    expect(detectTextConsent("Maybe, I need to think about it.")).toBeNull();
    expect(detectTextConsent("The light was green.")).toBeNull();
    expect(detectTextConsent("")).toBeNull();
  });
});
