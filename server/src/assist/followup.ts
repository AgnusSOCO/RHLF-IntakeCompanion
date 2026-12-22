/**
 * Follow-up cadence engine — deterministic nurture sequencing for calls that
 * ended without a signed retainer. Pure function: given the disposition and
 * the caller's consent/preference facts, emit the ordered attempt plan as
 * minute offsets from call end. The caller-side scheduler computes actual
 * datetimes and SHOULD snap each offset to a compliant contact window
 * (8–9am, 12–1pm, 5–7pm America/Los_Angeles — Las Vegas intake).
 *
 * Research encoded here:
 *   - Speed-to-lead: responding within 5 minutes makes contact 21x more
 *     likely; 78% of customers sign with the FIRST responder. Hence the
 *     day-0 double-touch: first attempt same day (within 45–60 minutes when
 *     the call was flagged urgent), a second touch hours later.
 *   - Cadence depth: high-performing intake teams attempt contact 7–9+ times
 *     across roughly day 0/1/2/3/5/7/10 before giving up. This engine emits
 *     exactly 8 attempts over ~10 days, front-loaded (3 of 8 in the first
 *     ~36 hours).
 *   - 22–28% of signings happen AFTER the 5th attempt — most firms quit at
 *     1–2. Attempts 6–8 are not optional padding; they are where a quarter
 *     of the revenue lives.
 *   - Channel mix matters: call + SMS + email. SMS is emitted ONLY when
 *     consent_to_text === "consent" (TCPA). Documented choice: when consent
 *     is unknown or revoked, SMS is SKIPPED ENTIRELY rather than sending a
 *     "consent-confirming" first text — an unsolicited consent-probe is still
 *     a text under the TCPA, so SMS slots degrade to email instead.
 *
 * All offsets are nominal day boundaries (multiples of 1440min) because the
 * output is relative by design; snapping to windows is the scheduler's job.
 */

export interface FollowupTask {
  attempt: number;
  offsetMinutes: number;
  channel: "call" | "sms" | "email";
  purpose: string;
  scriptHint: string;
}

export interface FollowupPlan {
  tasks: FollowupTask[];
  totalAttempts: number;
  channels: ("call" | "sms" | "email")[];
  stopConditions: string[];
}

const DAY = 1440; // minutes

/** Mandatory everywhere — the cadence dies the moment any of these fire. */
const BASE_STOP_CONDITIONS = [
  "caller signs or books",
  "caller opts out (TCPA)",
  "caller asks not to be contacted",
];

type Channel = "call" | "sms" | "email";

/** Normalize the free-text preferred_channel lead-sheet value. */
function normalizePreferred(raw?: string): Channel | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "text" || v === "sms" || v === "whatsapp") return "sms";
  if (v === "email" || v === "e-mail") return "email";
  if (v === "call" || v === "phone") return "call";
  return undefined;
}

interface Hint {
  en: string;
  es: string;
}

function hint(h: Hint, es: boolean): string {
  return es ? h.es : h.en;
}

function uniqueChannels(tasks: FollowupTask[]): Channel[] {
  const out: Channel[] = [];
  for (const t of tasks) if (!out.includes(t.channel)) out.push(t.channel);
  return out;
}

// ---------------------------------------------------------------------------
// Full-cadence content — 8 attempts over ~10 days.
// ---------------------------------------------------------------------------

interface CadenceSlot {
  offsetLabel: "first" | "second" | number;
  channelWithSms: Channel;
  channelNoSms: Channel;
  purpose: string;
  hintEn: string;
  hintEs: string;
}

/**
 * Day 0/1/2/3/5/7/10 with a day-0 double-tap = 8 attempts. Day 0 carries two
 * touches and day 1 follows inside 36 hours — the front-load. SMS slots
 * degrade to email when consent is absent (never dropped: the depth of the
 * cadence is the whole point).
 */
const FULL_CADENCE: CadenceSlot[] = [
  {
    offsetLabel: "first",
    channelWithSms: "call",
    channelNoSms: "call",
    purpose: "First callback — no commitment secured",
    hintEn: "Hi, this is Richard Harris Law Firm returning your call about your accident — do you have two minutes?",
    hintEs: "Hola, le habla el bufete Richard Harris sobre su accidente — ¿tiene dos minutos?",
  },
  {
    offsetLabel: "second",
    channelWithSms: "sms",
    channelNoSms: "email",
    purpose: "Same-day second touch — keep conversation warm",
    hintEn: "Hi, Richard Harris Law Firm here — we spoke earlier about your accident. Ready when you are; reply or call anytime.",
    hintEs: "Hola, bufete Richard Harris — hablamos antes sobre su accidente. Cuando usted quiera; responda o llame.",
  },
  {
    offsetLabel: DAY,
    channelWithSms: "call",
    channelNoSms: "call",
    purpose: "Day-one callback — reference their intake details",
    hintEn: "Hi again, following up on your call yesterday about the accident — the attorney can review everything today.",
    hintEs: "Hola de nuevo, le llamo por su llamada de ayer sobre el accidente — el abogado puede revisar todo hoy.",
  },
  {
    offsetLabel: 2 * DAY,
    channelWithSms: "email",
    channelNoSms: "email",
    purpose: "Day-two email — what to expect, no pressure",
    hintEn: "Sharing how the process works: free consultation, nothing due unless we win. Questions? Just reply — happy to help.",
    hintEs: "Le contamos cómo funciona: consulta gratis, no paga nada si no ganamos. ¿Dudas? Solo responda.",
  },
  {
    offsetLabel: 3 * DAY,
    channelWithSms: "call",
    channelNoSms: "call",
    purpose: "Day-three call — offer attorney review again",
    hintEn: "Checking in once more — the attorney review is free and your details are saved. Want me to schedule it?",
    hintEs: "Le contacto de nuevo — la revisión del abogado es gratis y sus datos están guardados. ¿Se la agendo?",
  },
  {
    offsetLabel: 5 * DAY,
    channelWithSms: "sms",
    channelNoSms: "email",
    purpose: "Day-five nudge — most firms quit by now",
    hintEn: "Still here whenever you're ready — injury claims have deadlines, so a quick call is worth it. Can we talk today?",
    hintEs: "Seguimos aquí cuando usted quiera — los reclamos tienen plazos, así que vale la pena hablar. ¿Hablamos hoy?",
  },
  {
    offsetLabel: 7 * DAY,
    channelWithSms: "email",
    channelNoSms: "email",
    purpose: "One-week check-in — offer easy scheduling",
    hintEn: "One week since we spoke — your consultation is still free and takes minutes. Reply with a good time.",
    hintEs: "Una semana desde que hablamos — su consulta sigue gratis y toma minutos. Responda con un buen horario.",
  },
  {
    offsetLabel: 10 * DAY,
    channelWithSms: "call",
    channelNoSms: "call",
    purpose: "Final attempt — close file politely, door open",
    hintEn: "Last time we'll reach out for now — if you ever need us, the consultation is free. Wishing you a full recovery.",
    hintEs: "Es la última vez que le contactamos por ahora — si nos necesita, la consulta es gratis. Le deseamos pronta recuperación.",
  },
];

function buildFullCadence(args: {
  canSms: boolean;
  preferred?: Channel;
  urgent: boolean;
  es: boolean;
}): FollowupTask[] {
  const firstOffset = args.urgent ? 45 : 180;
  const secondOffset = args.urgent ? 180 : 320;
  const tasks: FollowupTask[] = FULL_CADENCE.map((slot, idx) => {
    const offsetMinutes =
      slot.offsetLabel === "first"
        ? firstOffset
        : slot.offsetLabel === "second"
          ? secondOffset
          : slot.offsetLabel;
    let channel = args.canSms ? slot.channelWithSms : slot.channelNoSms;
    // The preferred channel leads attempts 1–2 (sms only when consented —
    // the normalize-then-gate order keeps TCPA ahead of preference).
    if (idx < 2 && args.preferred) channel = args.preferred;
    return {
      attempt: idx + 1,
      offsetMinutes,
      channel,
      purpose: slot.purpose,
      scriptHint: args.es ? slot.hintEs : slot.hintEn,
    };
  });
  return tasks;
}

// ---------------------------------------------------------------------------
// Light plans — confirmation/reminder touches around a committed appointment.
// Offsets are nominal: the actual appointment time is unknowable here, so
// "+1440" approximates "the day before / day of" — documented approximation,
// the scheduler should snap to the real appointment when known.
// ---------------------------------------------------------------------------

function buildLightPlan(disposition: string, opts: { canSms: boolean; preferred?: Channel; es: boolean }): FollowupTask[] {
  const firstChannel = opts.preferred ?? (opts.canSms ? "sms" : "call");
  if (disposition === "consultation-booked") {
    const confirm: FollowupTask = {
      attempt: 1,
      offsetMinutes: 120,
      channel: firstChannel,
      purpose: "Confirm consultation details in writing",
      scriptHint: opts.es
        ? "Hola, le confirma el bufete Richard Harris su consulta gratuita con nuestro abogado. Responda con cualquier pregunta."
        : "Hi, Richard Harris Law Firm confirming your free consultation with our attorney. Reply with any questions.",
    };
    const reminder: FollowupTask = {
      attempt: 2,
      offsetMinutes: DAY,
      channel: "call",
      purpose: "Consultation reminder — approximately day before",
      scriptHint: opts.es
        ? "Le esperamos en su consulta con nuestro abogado — avise si necesita cambiar la hora."
        : "Looking forward to your consultation with our attorney — let us know if you need to reschedule.",
    };
    return [confirm, reminder];
  }
  // callback-scheduled: confirm the commitment in writing, then a retry touch
  // just after the typical next-day callback window in case it missed.
  const confirm: FollowupTask = {
    attempt: 1,
    offsetMinutes: 120,
    channel: firstChannel,
    purpose: "Confirm the scheduled callback in writing",
    scriptHint: opts.es
      ? "Hola, confirmamos que le llamaremos a la hora acordada. Avise si algo cambia."
      : "Hi, confirming we will call you at the time we agreed. Let us know if anything changes.",
  };
  const retry: FollowupTask = {
    attempt: 2,
    offsetMinutes: DAY + 120,
    channel: "call",
    purpose: "Retry if the scheduled callback missed",
    scriptHint: opts.es
      ? "Disculpe, no logramos comunicarnos — ¿a qué hora le queda mejor que le llamemos?"
      : "Sorry we missed you — what time works better for us to call back?",
  };
  return [confirm, retry];
}

// ---------------------------------------------------------------------------
// Main entry.
// ---------------------------------------------------------------------------

export function buildFollowupPlan(args: {
  disposition: string;
  consentToText?: string;
  preferredChannel?: string;
  callerLanguage?: string;
  urgent?: boolean;
}): FollowupPlan | null {
  const canSms = args.consentToText === "consent";
  const preferredRaw = normalizePreferred(args.preferredChannel);
  // TCPA outranks preference: a text preference without consent degrades to
  // the default sequence rather than ever emitting an SMS.
  const preferred = preferredRaw === "sms" && !canSms ? undefined : preferredRaw;
  const es = args.callerLanguage === "es";
  const urgent = args.urgent === true;

  switch (args.disposition) {
    // Terminal / non-lead outcomes — no cadence. Signed callers go to case
    // management; spam and existing clients were never intake leads.
    case "signed":
    case "spam-or-wrong-number":
    case "existing-client":
    case "not-qualified":
      return null;

    case "consultation-booked":
    case "callback-scheduled": {
      const tasks = buildLightPlan(args.disposition, { canSms, preferred, es });
      return {
        tasks,
        totalAttempts: tasks.length,
        channels: uniqueChannels(tasks),
        stopConditions: [...BASE_STOP_CONDITIONS, "appointment completed or rescheduled"],
      };
    }

    case "needs-followup":
    case "dropped-unknown":
    case "incomplete": {
      const tasks = buildFullCadence({ canSms, preferred, urgent, es });
      return {
        tasks,
        totalAttempts: tasks.length,
        channels: uniqueChannels(tasks),
        stopConditions: [...BASE_STOP_CONDITIONS, "case declined after attorney review"],
      };
    }

    case "declined-with-care": {
      // Single courtesy touch: check in, re-surface the referral. Nothing
      // more — the caller was declined, not nurtured.
      const channel: Channel = preferred ?? (canSms ? "sms" : "call");
      const task: FollowupTask = {
        attempt: 1,
        offsetMinutes: DAY,
        channel,
        purpose: "Courtesy check-in — referral reminder",
        scriptHint: es
          ? "Hola, solo verificamos — ¿pudo contactar a la firma que le recomendamos? Queremos que esté en buenas manos."
          : "Hi, just checking in — were you able to reach the firm we recommended? We want you in good hands.",
      };
      return {
        tasks: [task],
        totalAttempts: 1,
        channels: [channel],
        stopConditions: [...BASE_STOP_CONDITIONS, "referral confirmed received"],
      };
    }

    default:
      // Unknown dispositions get no cadence — a wrong guess here texts people.
      return null;
  }
}
