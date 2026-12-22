import { describe, it, expect } from "vitest";
import { buildFollowupPlan, type FollowupPlan } from "../src/assist/followup";

function wordCount(s: string): number {
  return s.split(/\s+/).filter((tok) => /[a-záéíóúñü0-9]/i.test(tok)).length;
}

const FULL_CADENCE_DISPOSITIONS = ["needs-followup", "dropped-unknown", "incomplete"];
const NULL_DISPOSITIONS = ["signed", "spam-or-wrong-number", "existing-client", "not-qualified"];
const MANDATORY_STOPS = [
  "caller signs or books",
  "caller opts out (TCPA)",
  "caller asks not to be contacted",
];

function expectWellFormed(plan: FollowupPlan) {
  // 1-based sequential attempt numbering
  plan.tasks.forEach((task, idx) => expect(task.attempt).toBe(idx + 1));
  // offsets strictly increase — a cadence never doubles back on itself
  for (let i = 1; i < plan.tasks.length; i++) {
    expect(plan.tasks[i].offsetMinutes).toBeGreaterThan(plan.tasks[i - 1].offsetMinutes);
  }
  // content constraints from the contract
  for (const task of plan.tasks) {
    expect(wordCount(task.purpose)).toBeLessThanOrEqual(10);
    expect(wordCount(task.scriptHint)).toBeLessThanOrEqual(25);
    expect(["call", "sms", "email"]).toContain(task.channel);
  }
  expect(plan.totalAttempts).toBe(plan.tasks.length);
  // channels = exactly the channels the tasks use
  const used = [...new Set(plan.tasks.map((t) => t.channel))];
  expect(plan.channels).toEqual(used);
  for (const stop of MANDATORY_STOPS) {
    expect(plan.stopConditions).toContain(stop);
  }
}

// ---------------------------------------------------------------------------
// null cases — no cadence is appropriate
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — null cases", () => {
  it.each(NULL_DISPOSITIONS)("%s returns null", (disposition) => {
    expect(buildFollowupPlan({ disposition })).toBeNull();
    expect(
      buildFollowupPlan({ disposition, consentToText: "consent", preferredChannel: "text", urgent: true }),
    ).toBeNull();
  });

  it("unknown disposition strings return null (safe default)", () => {
    expect(buildFollowupPlan({ disposition: "attorney_review" })).toBeNull();
    expect(buildFollowupPlan({ disposition: "" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// full cadence — needs-followup / dropped-unknown / incomplete
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — full cadence shape", () => {
  it.each(FULL_CADENCE_DISPOSITIONS)("%s gets the 8-attempt cadence over ~10 days", (disposition) => {
    const plan = buildFollowupPlan({ disposition, consentToText: "consent" })!;
    expect(plan).not.toBeNull();
    expect(plan.totalAttempts).toBe(8);
    expect(plan.tasks).toHaveLength(8);
    // day 0/1/2/3/5/7/10 spacing — final attempt lands on day 10
    const last = plan.tasks[plan.tasks.length - 1];
    expect(last.offsetMinutes).toBe(10 * 1440);
    // front-loaded: 3 of 8 attempts inside the first 36 hours
    const early = plan.tasks.filter((t) => t.offsetMinutes <= 36 * 60);
    expect(early.length).toBeGreaterThanOrEqual(3);
    expectWellFormed(plan);
  });

  it("non-urgent first attempt is same-day but not inside the hour", () => {
    const plan = buildFollowupPlan({ disposition: "needs-followup" })!;
    expect(plan.tasks[0].offsetMinutes).toBeGreaterThan(60);
    expect(plan.tasks[0].offsetMinutes).toBeLessThanOrEqual(360);
  });

  it("urgent calls get the first attempt inside 60 minutes (speed-to-lead)", () => {
    const plan = buildFollowupPlan({ disposition: "needs-followup", urgent: true })!;
    expect(plan.tasks[0].offsetMinutes).toBeLessThanOrEqual(60);
    expectWellFormed(plan);
  });

  it("channel mix includes call, sms and email when consent exists", () => {
    const plan = buildFollowupPlan({ disposition: "needs-followup", consentToText: "consent" })!;
    expect(plan.channels).toContain("call");
    expect(plan.channels).toContain("sms");
    expect(plan.channels).toContain("email");
  });
});

// ---------------------------------------------------------------------------
// TCPA consent gating
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — SMS consent gating", () => {
  it("sms appears only when consentToText is exactly 'consent'", () => {
    const withConsent = buildFollowupPlan({ disposition: "needs-followup", consentToText: "consent" })!;
    expect(withConsent.tasks.some((t) => t.channel === "sms")).toBe(true);

    for (const bad of [undefined, "optout", "", "yes", "unknown"]) {
      const plan = buildFollowupPlan({ disposition: "needs-followup", consentToText: bad })!;
      expect(plan.tasks.every((t) => t.channel !== "sms")).toBe(true);
      expect(plan.channels).not.toContain("sms");
    }
  });

  it("no-consent cadence still runs 8 attempts — SMS slots degrade, never drop", () => {
    const plan = buildFollowupPlan({ disposition: "needs-followup", consentToText: "optout" })!;
    expect(plan.totalAttempts).toBe(8);
    expect(plan.channels).toContain("call");
    expect(plan.channels).toContain("email");
  });

  it("a text preference without consent never produces an SMS (TCPA outranks preference)", () => {
    const plan = buildFollowupPlan({
      disposition: "needs-followup",
      preferredChannel: "text",
      consentToText: undefined,
    })!;
    expect(plan.tasks.every((t) => t.channel !== "sms")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// preferred channel ordering
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — preferred channel leads attempts 1-2", () => {
  it("text preference with consent makes the first two attempts sms", () => {
    const plan = buildFollowupPlan({
      disposition: "needs-followup",
      consentToText: "consent",
      preferredChannel: "text",
    })!;
    expect(plan.tasks[0].channel).toBe("sms");
    expect(plan.tasks[1].channel).toBe("sms");
  });

  it("email preference makes the first two attempts email", () => {
    const plan = buildFollowupPlan({
      disposition: "needs-followup",
      preferredChannel: "email",
    })!;
    expect(plan.tasks[0].channel).toBe("email");
    expect(plan.tasks[1].channel).toBe("email");
  });

  it("call preference keeps the first two attempts as calls", () => {
    const plan = buildFollowupPlan({
      disposition: "needs-followup",
      consentToText: "consent",
      preferredChannel: "call",
    })!;
    expect(plan.tasks[0].channel).toBe("call");
    expect(plan.tasks[1].channel).toBe("call");
  });

  it("later attempts still mix channels regardless of preference", () => {
    const plan = buildFollowupPlan({
      disposition: "needs-followup",
      consentToText: "consent",
      preferredChannel: "text",
    })!;
    const later = plan.tasks.slice(2).map((t) => t.channel);
    expect(later).toContain("call");
    expect(later).toContain("email");
  });
});

// ---------------------------------------------------------------------------
// light plans — committed appointments
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — light plans", () => {
  it("consultation-booked gets 1-2 confirmation/reminder touches", () => {
    const plan = buildFollowupPlan({ disposition: "consultation-booked", consentToText: "consent" })!;
    expect(plan.totalAttempts).toBeGreaterThanOrEqual(1);
    expect(plan.totalAttempts).toBeLessThanOrEqual(2);
    // first confirmation lands same-day, reminder roughly a day out
    expect(plan.tasks[0].offsetMinutes).toBeLessThanOrEqual(360);
    expect(plan.tasks[plan.tasks.length - 1].offsetMinutes).toBeGreaterThanOrEqual(1440);
    expectWellFormed(plan);
  });

  it("callback-scheduled gets 1-2 confirmation/retry touches", () => {
    const plan = buildFollowupPlan({ disposition: "callback-scheduled" })!;
    expect(plan.totalAttempts).toBeGreaterThanOrEqual(1);
    expect(plan.totalAttempts).toBeLessThanOrEqual(2);
    expectWellFormed(plan);
  });

  it("declined-with-care gets exactly one courtesy touch", () => {
    const plan = buildFollowupPlan({ disposition: "declined-with-care" })!;
    expect(plan.totalAttempts).toBe(1);
    expect(plan.tasks[0].attempt).toBe(1);
    expect(plan.tasks[0].purpose.toLowerCase()).toContain("referral");
    expectWellFormed(plan);
  });

  it("light plans never send sms without consent", () => {
    const plan = buildFollowupPlan({ disposition: "consultation-booked", consentToText: "optout" })!;
    expect(plan.tasks.every((t) => t.channel !== "sms")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// stop conditions + language
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — stop conditions and language", () => {
  it("every plan type carries the three mandatory stop conditions", () => {
    const dispositions = [
      "needs-followup",
      "dropped-unknown",
      "incomplete",
      "consultation-booked",
      "callback-scheduled",
      "declined-with-care",
    ];
    for (const disposition of dispositions) {
      const plan = buildFollowupPlan({ disposition })!;
      expect(plan).not.toBeNull();
      for (const stop of MANDATORY_STOPS) {
        expect(plan.stopConditions).toContain(stop);
      }
    }
  });

  it("script hints are Spanish when callerLanguage is 'es'", () => {
    const es = buildFollowupPlan({ disposition: "needs-followup", callerLanguage: "es" })!;
    const en = buildFollowupPlan({ disposition: "needs-followup", callerLanguage: "en" })!;
    expect(es.tasks[0].scriptHint).not.toBe(en.tasks[0].scriptHint);
    // Spanish hints carry unmistakable Spanish markers
    expect(es.tasks[0].scriptHint).toMatch(/¿|le habla|bufete/i);
    expect(en.tasks[0].scriptHint).toMatch(/this is|Hi/i);
    // every task localized, not just the first
    for (const task of es.tasks) {
      expect(task.scriptHint).not.toBe(en.tasks[task.attempt - 1].scriptHint);
    }
  });

  it("defaults to English hints when callerLanguage is undefined", () => {
    const plan = buildFollowupPlan({ disposition: "needs-followup" })!;
    expect(plan.tasks[0].scriptHint).toMatch(/this is|Hi/i);
  });

  it("Spanish localization also applies to light and courtesy plans", () => {
    const light = buildFollowupPlan({ disposition: "consultation-booked", callerLanguage: "es" })!;
    expect(light.tasks[0].scriptHint).toMatch(/consulta|abogado/i);
    const courtesy = buildFollowupPlan({ disposition: "declined-with-care", callerLanguage: "es" })!;
    expect(courtesy.tasks[0].scriptHint).toMatch(/verificamos|recomendamos/i);
  });
});

// ---------------------------------------------------------------------------
// cross-cutting invariants
// ---------------------------------------------------------------------------

describe("buildFollowupPlan — invariants across every plan", () => {
  it("all tasks respect the word-count contract in both languages", () => {
    for (const disposition of [
      "needs-followup",
      "consultation-booked",
      "callback-scheduled",
      "declined-with-care",
    ]) {
      for (const lang of ["en", "es", undefined]) {
        const plan = buildFollowupPlan({
          disposition,
          callerLanguage: lang,
          consentToText: "consent",
        })!;
        expectWellFormed(plan);
      }
    }
  });
});
