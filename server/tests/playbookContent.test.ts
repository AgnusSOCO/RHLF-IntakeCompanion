import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { INTAKE_CHECKLIST } from "../src/assist/checklist";
import { scanAgentCompliance } from "../src/assist/compliance";
import { ObjectionEngine } from "../src/assist/objections";

/**
 * Content-validation tests for the firm-approved playbook and the dynamic
 * intake script. These guard the data files themselves — schema shape,
 * bilingual completeness, pattern hygiene, and compliance constraints
 * (no fee percentages, no dollar amounts, no outcome promises).
 */

const playbookPath = path.resolve(__dirname, "..", "playbook", "playbook.json");
const scriptPath = path.resolve(__dirname, "..", "playbook", "script.json");

interface BilingualText {
  en: string;
  es: string;
}

interface PlaybookEntry {
  id: string;
  title: string;
  patterns: string[];
  responses?: BilingualText;
  answers?: BilingualText;
  followUp?: BilingualText;
  escalate?: boolean;
}

interface ScriptStepDef {
  id: string;
  label: string;
  text: string;
  field?: string;
  autoAfter?: number;
}

interface ScriptSectionDef {
  id: string;
  title: string;
  when?: { field?: string; matches?: string; flag?: string };
  steps: ScriptStepDef[];
}

const playbook = JSON.parse(fs.readFileSync(playbookPath, "utf8")) as {
  objections: PlaybookEntry[];
  faqs: PlaybookEntry[];
};
const script = JSON.parse(fs.readFileSync(scriptPath, "utf8")) as {
  sections: ScriptSectionDef[];
};

const allEntries: { entry: PlaybookEntry; kind: "objection" | "faq" }[] = [
  ...playbook.objections.map((entry) => ({ entry, kind: "objection" as const })),
  ...playbook.faqs.map((entry) => ({ entry, kind: "faq" as const })),
];

/** Firm-side content must never contain these — compliance guardrails. */
const FORBIDDEN: { re: RegExp; why: string }[] = [
  { re: /%/, why: "fee percentage or percent sign" },
  { re: /\$\s?\d/, why: "dollar amount" },
  { re: /\b\d[\d,]*\s*(dollars|d[oó]lares)\b/i, why: "dollar amount in words" },
  {
    re: /we will win|you will win|you're going to win|you are going to win|we guarantee|guaranteed to win|guaranteed outcome|promise you|we can't lose|can't lose your case|garantizo|garantizamos|ganamos tu caso|ganamos su caso|ganaremos|seguro que gana|le vamos a ganar|vamos a ganar/i,
    why: "outcome promise or guarantee",
  },
];

function firmFacingStrings(entry: PlaybookEntry): string[] {
  const out: string[] = [entry.title];
  for (const key of ["responses", "answers", "followUp"] as const) {
    const body = entry[key];
    if (body) out.push(body.en, body.es);
  }
  return out;
}

describe("playbook.json — coverage expansion actually happened", () => {
  it("has at least 9 objection categories", () => {
    expect(playbook.objections.length).toBeGreaterThanOrEqual(9);
  });

  it("has at least 7 FAQs", () => {
    expect(playbook.faqs.length).toBeGreaterThanOrEqual(7);
  });

  it("objection and faq ids are unique", () => {
    const ids = allEntries.map(({ entry }) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("playbook.json — schema shape", () => {
  it("every entry has required fields with correct types", () => {
    for (const { entry, kind } of allEntries) {
      expect(typeof entry.id, `${kind} entry missing id`).toBe("string");
      expect(entry.id.trim().length).toBeGreaterThan(0);
      expect(typeof entry.title, `${entry.id} missing title`).toBe("string");
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(Array.isArray(entry.patterns), `${entry.id} patterns not array`).toBe(true);
      expect(entry.patterns.length, `${entry.id} needs patterns`).toBeGreaterThanOrEqual(4);
      if (entry.escalate !== undefined) {
        expect(typeof entry.escalate, `${entry.id} escalate not boolean`).toBe("boolean");
      }
    }
  });

  it("objections use responses; faqs use answers; exactly one body type each", () => {
    for (const { entry, kind } of allEntries) {
      const hasResponses = entry.responses !== undefined;
      const hasAnswers = entry.answers !== undefined;
      expect(hasResponses || hasAnswers, `${entry.id} has no response/answer body`).toBe(true);
      expect(hasResponses && hasAnswers, `${entry.id} has both responses and answers`).toBe(false);
      if (kind === "objection") expect(hasResponses, `${entry.id} objection should use responses`).toBe(true);
      if (kind === "faq") expect(hasAnswers, `${entry.id} faq should use answers`).toBe(true);
    }
  });

  it("every entry has BOTH en and es body text, non-empty", () => {
    for (const { entry } of allEntries) {
      const body = entry.responses ?? entry.answers;
      expect(body, `${entry.id} missing body`).toBeDefined();
      expect(typeof body!.en, `${entry.id} missing en body`).toBe("string");
      expect(typeof body!.es, `${entry.id} missing es body`).toBe("string");
      expect(body!.en.trim().length, `${entry.id} empty en body`).toBeGreaterThan(0);
      expect(body!.es.trim().length, `${entry.id} empty es body`).toBeGreaterThan(0);
    }
  });

  it("every entry has BOTH en and es followUp, non-empty", () => {
    for (const { entry } of allEntries) {
      expect(entry.followUp, `${entry.id} missing followUp`).toBeDefined();
      expect(typeof entry.followUp!.en, `${entry.id} missing en followUp`).toBe("string");
      expect(typeof entry.followUp!.es, `${entry.id} missing es followUp`).toBe("string");
      expect(entry.followUp!.en.trim().length, `${entry.id} empty en followUp`).toBeGreaterThan(0);
      expect(entry.followUp!.es.trim().length, `${entry.id} empty es followUp`).toBeGreaterThan(0);
    }
  });

  it("responses stay speakable — no body over 3 sentences-ish length", () => {
    for (const { entry } of allEntries) {
      const body = entry.responses ?? entry.answers;
      // Generous ceiling: ~3 warm sentences should never exceed 700 chars.
      expect(body!.en.length, `${entry.id} en body too long to say verbatim`).toBeLessThanOrEqual(700);
      expect(body!.es.length, `${entry.id} es body too long to say verbatim`).toBeLessThanOrEqual(700);
    }
  });
});

describe("playbook.json — pattern hygiene", () => {
  it("patterns are non-empty strings", () => {
    for (const { entry } of allEntries) {
      for (const p of entry.patterns) {
        expect(typeof p, `${entry.id} has non-string pattern`).toBe("string");
        expect(p.trim().length, `${entry.id} has blank pattern`).toBeGreaterThan(0);
      }
    }
  });

  it("patterns are lowercase-safe (matching is lowercase substring)", () => {
    for (const { entry } of allEntries) {
      for (const p of entry.patterns) {
        expect(p, `${entry.id} pattern not lowercase: "${p}"`).toBe(p.toLowerCase());
      }
    }
  });

  it("no exact duplicate patterns within an entry", () => {
    for (const { entry } of allEntries) {
      const lowered = entry.patterns.map((p) => p.toLowerCase());
      expect(new Set(lowered).size, `${entry.id} has duplicate patterns`).toBe(lowered.length);
    }
  });

  it("patterns are reasonably specific (no ultra-short matchers)", () => {
    for (const { entry } of allEntries) {
      for (const p of entry.patterns) {
        expect(
          p.length,
          `${entry.id} pattern too short and will false-positive: "${p}"`
        ).toBeGreaterThanOrEqual(5);
      }
    }
  });
});

describe("playbook.json — compliance content scan", () => {
  it("no forbidden content in any firm-facing string", () => {
    for (const { entry } of allEntries) {
      for (const text of firmFacingStrings(entry)) {
        for (const { re, why } of FORBIDDEN) {
          expect(re.test(text), `${entry.id} contains ${why}: "${text.slice(0, 90)}…"`).toBe(false);
        }
      }
    }
  });

  it("approved verbatim language passes the live agent-compliance scanner cleanly", () => {
    // Agents read these responses verbatim — they must not trip the same
    // guardrails that police live agent speech (legal conclusions, fee quotes,
    // outcome promises, valuations, deadline answers, representation claims).
    const hits: string[] = [];
    const scan = (label: string, text: string) => {
      for (const h of scanAgentCompliance(text)) {
        hits.push(`${h.severity}:${h.rule} @ ${label} -> "${h.matchedText}"`);
      }
    };
    for (const { entry } of allEntries) {
      for (const key of ["responses", "answers", "followUp"] as const) {
        const body = entry[key];
        if (body) {
          scan(`${entry.id}.${key}.en`, body.en);
          scan(`${entry.id}.${key}.es`, body.es);
        }
      }
    }
    expect(hits, "compliance hits:\n" + hits.join("\n")).toHaveLength(0);
  });
});

describe("script.json — schema shape", () => {
  it("has sections with required fields", () => {
    expect(Array.isArray(script.sections)).toBe(true);
    expect(script.sections.length).toBeGreaterThanOrEqual(9);
    for (const sec of script.sections) {
      expect(typeof sec.id, "section missing id").toBe("string");
      expect(sec.id.trim().length).toBeGreaterThan(0);
      expect(typeof sec.title, `${sec.id} missing title`).toBe("string");
      expect(Array.isArray(sec.steps), `${sec.id} steps not array`).toBe(true);
      expect(sec.steps.length, `${sec.id} has no steps`).toBeGreaterThan(0);
    }
  });

  it("section ids are unique", () => {
    const ids = script.sections.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("step ids are unique across the whole script", () => {
    const ids = script.sections.flatMap((s) => s.steps.map((st) => st.id));
    expect(new Set(ids).size, "duplicate step ids break manual done-marking").toBe(ids.length);
  });

  it("every step has id, label and text", () => {
    for (const sec of script.sections) {
      for (const st of sec.steps) {
        expect(typeof st.id, `${sec.id} step missing id`).toBe("string");
        expect(typeof st.label, `${sec.id}/${st.id} missing label`).toBe("string");
        expect(st.label.trim().length).toBeGreaterThan(0);
        expect(typeof st.text, `${sec.id}/${st.id} missing text`).toBe("string");
        expect(st.text.trim().length, `${sec.id}/${st.id} empty text`).toBeGreaterThan(0);
        if (st.autoAfter !== undefined) {
          expect(typeof st.autoAfter, `${sec.id}/${st.id} autoAfter not number`).toBe("number");
        }
      }
    }
  });

  it("every step field reference is a valid checklist id", () => {
    const validIds = new Set<string>(INTAKE_CHECKLIST.map((c) => c.id));
    for (const sec of script.sections) {
      for (const st of sec.steps) {
        if (st.field !== undefined) {
          expect(
            validIds.has(st.field),
            `${sec.id}/${st.id} references unknown checklist field "${st.field}"`
          ).toBe(true);
        }
      }
    }
  });

  it("every `when` condition is well-formed and regexes compile", () => {
    const validIds = new Set<string>(INTAKE_CHECKLIST.map((c) => c.id));
    for (const sec of script.sections) {
      if (!sec.when) continue;
      if (sec.when.field !== undefined) {
        expect(
          validIds.has(sec.when.field),
          `${sec.id} when.field references unknown checklist field "${sec.when.field}"`
        ).toBe(true);
      }
      for (const key of ["matches", "flag"] as const) {
        const re = sec.when[key];
        if (re !== undefined) {
          expect(typeof re).toBe("string");
          expect(() => new RegExp(re, "i"), `${sec.id} invalid regex in when.${key}: ${re}`).not.toThrow();
        }
      }
    }
  });

  it("script step text contains no forbidden content", () => {
    for (const sec of script.sections) {
      for (const st of sec.steps) {
        for (const { re, why } of FORBIDDEN) {
          expect(re.test(st.text), `${sec.id}/${st.id} contains ${why}`).toBe(false);
          expect(re.test(st.label), `${sec.id}/${st.id} label contains ${why}`).toBe(false);
        }
      }
    }
  });
});

describe("playbook.json — golden phrases regression corpus (via production engine)", () => {
  // How callers actually say it — colloquial EN/ES. Each phrase must route to
  // the right entry through the real ObjectionEngine matching path. A fresh
  // engine per phrase avoids the 45s per-entry cooldown.
  const GOLDEN: [string, string, "en" | "es"][] = [
    // objections
    ["I mean, how much does it cost to even talk to you?", "cost", "en"],
    ["es que está muy caro, no sé", "cost", "es"],
    ["es que no puedo pagar un abogado ahora", "cost", "es"],
    ["I NEED TO THINK ABOUT IT first", "think", "en"],
    ["lo voy a pensar mejor", "think", "es"],
    ["let me sleep on it and I'll call you back", "think", "en"],
    ["I want to talk to my husband before deciding", "family", "en"],
    ["primero tengo que hablar con mi esposa", "family", "es"],
    ["I already have an attorney handling this", "has-attorney", "en"],
    ["es que ya tengo abogado para el caso", "has-attorney", "es"],
    ["I don't want to sue anyone, that's not who I am", "no-sue", "en"],
    ["no quiero demandar a nadie, no soy así", "no-sue", "es"],
    ["I'll just deal with the insurance myself", "handle-myself", "en"],
    ["yo lo quiero arreglar por mi cuenta", "handle-myself", "es"],
    ["the insurance already offered me money", "insurer-offer", "en"],
    ["es que ya me ofrecieron dinero del seguro", "insurer-offer", "es"],
    ["I don't know if I have a case or not", "not-sure-case", "en"],
    ["no sé si tengo caso la verdad", "not-sure-case", "es"],
    ["it's really not that serious, I'm just a little sore", "minor-injury", "en"],
    ["no fue tan grave la verdad", "minor-injury", "es"],
    ["honestly this is too much right now", "overwhelmed", "en"],
    ["no tengo papeles, no sé si puedo hacer esto", "immigration-status", "es"],
    // faqs
    ["how much is my case worth though?", "case-worth", "en"],
    ["cuánto vale mi caso?", "case-worth", "es"],
    ["how long will it take to resolve?", "how-long", "en"],
    ["are you a lawyer or what?", "are-you-a-lawyer", "en"],
    ["es usted abogado o quién es?", "are-you-a-lawyer", "es"],
    ["should I talk to the insurance adjuster?", "talk-to-insurance", "en"],
    ["el ajustador me está llamando todos los días", "talk-to-insurance", "es"],
    ["what happens at the consultation exactly?", "consultation-expect", "en"],
    ["qué pasa en la consulta?", "consultation-expect", "es"],
    ["do you handle cases like mine?", "case-types", "en"],
    ["ustedes manejan casos de resbalones?", "case-types", "es"],
    ["can I switch lawyers in the middle of a case?", "switch-lawyers", "en"],
    ["mi abogado no me contesta las llamadas", "switch-lawyers", "es"],
    ["can you come to me? I can't drive", "come-to-me", "en"],
    ["estoy en el hospital y no puedo ir", "come-to-me", "es"],
  ];

  it("every golden phrase routes to its intended entry", () => {
    const misses: string[] = [];
    for (const [phrase, wantId, lang] of GOLDEN) {
      const engine = new ObjectionEngine();
      engine.load();
      const hit = engine.detect(phrase, lang);
      if (!hit) misses.push(`NO MATCH for "${phrase}" (wanted ${wantId})`);
      else if (hit.objectionId !== wantId)
        misses.push(`"${phrase}" -> ${hit.objectionId} (wanted ${wantId})`);
    }
    expect(misses, "routing failures:\n" + misses.join("\n")).toHaveLength(0);
  });

  it("responses come back in the caller's language", () => {
    const engine = new ObjectionEngine();
    engine.load();
    const hitEs = engine.detect("es que no puedo pagar un abogado ahora", "es");
    expect(hitEs!.language).toBe("es");
    expect(hitEs!.response).toMatch(/costo|pagar/i);
    expect(hitEs!.followUp.length).toBeGreaterThan(0);
  });

  it("routine intake speech does not trigger any entry", () => {
    const benign = [
      "my name is Maria Garcia and I live in Henderson",
      "it happened on flamingo road",
      "I was driving to work on Tuesday",
      "the other driver hit me from behind",
      "my back and neck hurt a lot",
      "I went to the ER that same night",
      "I work at a casino on the strip",
      "I have two kids at home waiting for me",
      "my husband was driving the car",
      "the light was green when I entered the intersection",
      "Carolina is my sister",
      "she is from north carolina",
      "me duele mucho la espalda y el cuello",
      "fue en la esquina de flamingo y las vegas boulevard",
      "iba caminando a mi trabajo",
      "el otro carro me pegó por atrás",
      "fui al hospital esa misma noche",
      "trabajo en un restaurante en el strip",
      "pasó hace como dos semanas",
      "tengo dos hijos en casa",
    ];
    const hits: string[] = [];
    for (const phrase of benign) {
      const engine = new ObjectionEngine();
      engine.load();
      const hit = engine.detect(phrase, "en");
      if (hit) hits.push(`"${phrase}" -> ${hit.objectionId}`);
    }
    expect(hits, "false positives:\n" + hits.join("\n")).toHaveLength(0);
  });
});

describe("script.json — required expansion content present", () => {
  it("has a first-call close section offering the retainer during the call", () => {
    const close = script.sections.find((s) => s.id === "close");
    expect(close, "no close section").toBeDefined();
    const text = close!.steps.map((s) => s.text.toLowerCase()).join(" ");
    expect(text).toMatch(/text or email|texts or email|email right now/);
    expect(text).toMatch(/stay right here on the line|stay on the line|on the line while/);
    expect(text).toMatch(/calendar|schedule|meeting/);
  });

  it("has case-type branch sections", () => {
    const ids = script.sections.map((s) => s.id);
    for (const want of ["passengers", "truck_branch", "rideshare_branch", "hit_run_branch", "insurance_interactions"]) {
      expect(ids, `missing section ${want}`).toContain(want);
    }
  });

  it("branch sections are conditional, not always-on", () => {
    for (const id of ["passengers", "truck_branch", "rideshare_branch", "hit_run_branch"]) {
      const sec = script.sections.find((s) => s.id === id)!;
      expect(sec.when, `${id} should be conditional`).toBeDefined();
    }
  });
});
