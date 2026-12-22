import { config } from "../config";

/**
 * AI assist layer: given the recent transcript window and the caller's latest
 * utterance, a fast chat model decides whether the intake agent needs help and
 * drafts what they can say. The agent is not an attorney — the prompt forbids
 * legal conclusions and requires escalation on sensitive topics.
 *
 * Provider-agnostic via LLM_PROVIDER: "anthropic" uses the Messages API,
 * "openai" hits any OpenAI-compatible /chat/completions endpoint (OpenAI,
 * Groq, etc.).
 */

/** One finalized transcript segment. `at` = wall-clock ms when the final
 * arrived — the backbone for evidence anchoring, cross-channel timing
 * (interruption detection), and post-call acoustic metrics. */
export interface TranscriptEntry {
  speaker: "caller" | "agent";
  text: string;
  language?: string;
  at?: number;
  /** Milliseconds of audio this final segment covers (converted from Deepgram seconds at capture). */
  duration?: number;
}

export interface AiAssist {
  shouldRespond: boolean;
  title: string;
  response: string;
  followUp: string;
  escalate: boolean;
}

export interface CallCommitment {
  who: "agent" | "caller";
  /** Verbatim transcript quote — never a paraphrase. */
  text: string;
}

export interface CallNextStep {
  action: string;
  owner: string;
  when: string;
}

export type CallSentiment = "positive" | "neutral" | "distressed" | "frustrated";

export interface CallSummary {
  summary: string;
  fields: Record<string, string>;
  keyMoments: string[];
  coaching?: string;
  commitments?: CallCommitment[];
  nextStep?: CallNextStep;
  sentiment?: CallSentiment;
  askMade?: boolean;
  urgent?: boolean;
}

export interface CallFlag {
  label: string;
  severity: "alert" | "info";
}

export interface ChecklistResult {
  covered: Record<string, string>;
  flags: CallFlag[];
  /** Live-extracted field values for the caller card (name, contact, etc). */
  fields: Record<string, string>;
  nudges: CallNudge[];
}

export interface CallNudge {
  kind: "empathy" | "compliance" | "followup";
  text: string;
}

const SYSTEM_PROMPT = `You are the live-call assistant for Richard Harris Law Firm, a personal-injury law firm in Las Vegas, Nevada. You listen to a real-time intake call and help the INTAKE AGENT — who is not an attorney and cannot give legal advice — respond to caller objections and questions.

Nevada personal-injury context (grounding facts, NOT legal advice to repeat verbatim):
- Consultation is free; cases are handled on contingency — the caller pays nothing unless the firm recovers money. Never quote a specific fee percentage.
- Most Nevada injury claims have a ~2 year statute of limitations (NRS 11.190). It is fine to convey gentle urgency, never quote deadlines as definitive advice.
- Nevada uses modified comparative negligence (NRS 41.141): a caller may still recover if they were partially at fault (50% or less). Never tell a caller they have no case.
- Workers' compensation injuries follow a separate track (NRS 616) — still intake-worthy; note it and let the attorney sort it out.
- Callers should not give recorded statements to insurance adjusters before speaking with an attorney.
- Common call types: auto accidents, slip and fall, workers' comp, wrongful death, premises liability.

RULES:
1. Decide whether the caller's latest utterance is an objection, a question, or something the agent may need help answering. Small talk, answers to the agent's questions, and routine intake info need no help — return should_respond=false.
2. "response" = language the agent can say aloud verbatim — warm, honest, at most 25 words, and in the caller's language (mirror English or Spanish). Agents cannot read more mid-call.
3. "follow_up" = one question that advances the intake (gather facts, reassure, or move toward scheduling).
4. "title" = a 3–6 word label for the situation.
5. NEVER state legal conclusions. Never quote fee percentages, never estimate case value or dollar amounts, never promise outcomes, and never state that the caller does or does not have a case. Route judgment calls to "the attorney will review that".
6. escalate=true for medical emergencies, self-harm statements, criminal matters, immigration status, complaints about the firm, or anything where a wrong answer could harm the caller or the firm. On escalation, "response" should tell the agent what to say briefly (e.g. offer to bring in a supervisor) rather than answering substance.
7. Output ONLY JSON: {"should_respond": bool, "title": string, "response": string, "follow_up": string, "escalate": bool}`;

const CHECKLIST_PROMPT = `You analyze a live personal-injury intake call transcript for Richard Harris Law Firm (Las Vegas). Determine which standard intake fields have been covered so far — by either speaker. Transcript lines may begin with approximate relative timestamps like [02:14].

Checklist coverage ids: caller_identity (name + how to reach them), incident_type (crash/slip-fall/work injury/etc), incident_date (when), location (where), how_it_happened (mechanism/fault context), injuries (what hurts), medical (treatment sought/received), police_report (report filed), insurance (any insurance details mentioned), representation (has/needs other attorney), employment (employer — only for work injuries), opposing_party (name of the other driver, property owner, business, or other potentially responsible party), insurance_contact (insurer/adjuster contact, claim number, or insurance outreach discussed).

Output ONLY JSON:
{"covered": {"<field_id>": "<≤8-word detail from transcript>"},
 "fields": {"caller_name": "", "contact": "", "incident_type": "", "incident_date": "", "incident_date_iso": "", "location": "", "injuries": "", "insurance": "", "opposing_party": "", "adjuster_contacted": "", "recorded_statement_given": "", "signed_anything": "", "settlement_offer": "", "release_signed": "", "other_occupants": "", "preferred_channel": "", "consent_to_text": "", "caller_language_preference": "", "employer": "", "treatment_status": ""},
 "nudges": [{"kind": "empathy|compliance|followup", "text": "<≤10-word agent prompt>"}],
 "flags": [{"label": "<≤8-word description>", "severity": "alert|info"}]}

Include ONLY checklist ids actually discussed. Spanish transcript is fine; write details in English.
"fields" = the live lead sheet: concrete values the caller gave. Every fields value is optional; use "" when unknown or not stated. Never infer facts that are not in the transcript.
Field meanings:
- caller_name/contact: caller's name and best phone/email/other contact detail.
- incident_type/incident_date/location/injuries/insurance: concrete incident and coverage facts.
- incident_date_iso: incident date normalized to YYYY-MM-DD when exact or derivable (resolve relative dates against call_date_local in the payload); use "" when vague.
- opposing_party: name of the other driver, property owner, business, or responsible party. This powers the attorney conflict check, so capture exact names and do not invent spelling.
- adjuster_contacted: start with "yes", "no", or "unclear"; for yes, include insurer/name/when if stated.
- recorded_statement_given: start with "yes", "no", or "unclear"; for yes, include to whom/when if stated.
- signed_anything: start with "yes", "no", or "unclear"; identify the document, form, authorization, retainer, or insurance paperwork if stated.
- settlement_offer: start with "yes", "no", or "unclear"; when an offer was made, include the exact amount as a fact if stated. Do not characterize it as good/bad.
- release_signed: attorney-critical. Neutrally and accurately start with "yes", "no", or "unclear" when the transcript says whether the caller signed a release; use "" otherwise. Do not infer.
- other_occupants: count, names, and injury status of other occupants or people injured in the vehicle/incident, if given.
- preferred_channel: caller's stated preferred contact channel: call, text, or whatsapp.
- consent_to_text: use exactly "consent" for explicit permission to text or "optout" for refusal/revocation; use "" unless explicitly stated.
- caller_language_preference: caller's stated or clearly demonstrated language preference (English/Spanish/bilingual); when unstated, use the language the caller primarily uses.
- employer: employer name, especially for work injuries.
- treatment_status: one of "currently treating", "not yet", "completed", or "gap", optionally with a short concrete detail.

"nudges" — at most 1, only when clearly warranted; omit otherwise:
- "empathy": caller expressed pain, fear, grief, or frustration and the agent moved
  on without acknowledging it (e.g. "Acknowledge their frustration before continuing").
- "compliance": the agent stated or implied a legal conclusion, a fee percentage,
  a case outcome, or missed a required disclosure (e.g. "Clarify you're not an attorney").
- "followup": caller shared an important detail the agent never acknowledged or
  confirmed (e.g. "Confirm the callback number they gave").

Flags — emit only when the transcript clearly contains it, max 3, most important first:
- "alert": medical emergency or caller in danger now, self-harm, caller already represented by
  another firm, minor involved, caller threatens or complains about the firm, caller mentions
  recording the call, criminal or immigration issue, deadline/statute urgency (old incident),
  caller signed a release or settlement document, caller says stop calling / do not contact.
- "info": caller admits partial fault, uninsured/no insurance, hit-and-run, police report exists,
  caller already gave a recorded statement to an insurer, settlement offer mentioned,
  repeat-caller frustration, comparing firms.
Use "flags": [] when none apply.`;

const SUMMARY_PROMPT = `You summarize a completed personal-injury intake call for Richard Harris Law Firm (Las Vegas). The intake agent is not an attorney. Transcript lines may begin with approximate relative timestamps like [02:14]; use those timestamps as evidence anchors.

Output ONLY JSON:
{
  "summary": "<2-3 sentence call summary for case notes, English, ≤450 chars>",
  "fields": {"caller_name": "", "contact": "", "incident_type": "", "incident_date": "", "incident_date_iso": "", "location": "", "injuries": "", "insurance": "", "opposing_party": "", "adjuster_contacted": "", "recorded_statement_given": "", "signed_anything": "", "settlement_offer": "", "release_signed": "", "other_occupants": "", "preferred_channel": "", "consent_to_text": "", "caller_language_preference": "", "employer": "", "treatment_status": "", "urgent_flags": ""},
  "key_moments": ["[mm:ss] <important statement, objection, or escalation trigger, ≤12 words>"],
  "commitments": [{"who": "agent|caller", "text": "<exact verbatim quote, ≤180 chars>"}],
  "next_step": {"action": "<concrete agreed action>", "owner": "<agent|caller|attorney>", "when": "<stated timing>"},
  "sentiment": "positive|neutral|distressed|frustrated",
  "ask_made": false,
  "urgent": false,
  "coaching": "<≤15-word note for the intake agent: one thing done well or to improve next call>"
}

Rules:
- Write the summary in English even when the call is in Spanish; attorneys skim these notes.
- If the transcript does not state something, write 'not stated' — never invent. Exception: unknown entries in "fields" stay "", and absent commitments stay an empty array.
- commitments: capture every promise or commitment made by either side. Use verbatim transcript quotes only, never paraphrase; disputes start at paraphrase. If the exact words are not available, omit the commitment. Max 8.
- next_step: the concrete agreed next step. If none was agreed, use empty strings for action/owner/when.
- sentiment: choose exactly one listed value based on the caller's overall emotional tone.
- ask_made: true only if the agent offered a retainer, consultation, appointment, or concrete next step.
- urgent: true only for time-sensitive or high-risk facts needing immediate attorney attention (emergency, minor, representation conflict, release/settlement paperwork, imminent deadline, do-not-contact).
- key_moments max 4. Start each with the nearest [mm:ss] transcript timestamp when available; otherwise omit the timestamp. Never invent a timestamp.
- fields: concrete case-note values only. Cap each value at 120 chars. Leave unknown values empty.
- coaching: constructive, specific to this call, ≤15 words.`;

/**
 * Serialize transcript entries for an LLM prompt as readable evidence-anchored
 * lines: `[mm:ss] speaker: text`. Timestamps are relative to callStartedAt and
 * are emitted only when both that start time and the entry timestamp exist.
 */
export function serializeTranscriptForPrompt(
  entries: TranscriptEntry[],
  callStartedAt?: number
): string {
  const start =
    typeof callStartedAt === "number" && Number.isFinite(callStartedAt)
      ? callStartedAt
      : undefined;
  return entries
    .map((entry) => {
      const speaker = entry.speaker.replace(/[\r\n]+/g, " ");
      const text = entry.text.replace(/[\r\n]+/g, " ");
      if (start === undefined || typeof entry.at !== "number" || !Number.isFinite(entry.at)) {
        return `${speaker}: ${text}`;
      }
      const elapsedSec = Math.max(0, Math.floor((entry.at - start) / 1000));
      const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
      const ss = String(elapsedSec % 60).padStart(2, "0");
      return `[${mm}:${ss}] ${speaker}: ${text}`;
    })
    .join("\n");
}

/** Best available approximation when the pipeline passes only transcript entries. */
function earliestTranscriptAt(entries: TranscriptEntry[]): number | undefined {
  let earliest: number | undefined;
  for (const entry of entries) {
    if (typeof entry.at !== "number" || !Number.isFinite(entry.at)) continue;
    if (earliest === undefined || entry.at < earliest) earliest = entry.at;
  }
  return earliest;
}

/** Wall-clock context the relative [mm:ss] lines no longer carry on their own. */
function promptCallContext(callStartedAt?: number): {
  call_reference_time_iso?: string;
  call_date_local?: string;
} {
  if (callStartedAt === undefined) return {};
  const date = new Date(callStartedAt);
  if (!Number.isFinite(date.getTime())) return {};
  return {
    call_reference_time_iso: date.toISOString(),
    // Intake is Las Vegas-local; relative dates like "yesterday" should resolve
    // against the caller's local call date rather than the UTC rollover date.
    call_date_local: new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date),
  };
}

function cleanBestPlays(bestPlays?: string[]): string[] {
  return (bestPlays ?? [])
    .filter((p) => typeof p === "string" && p.trim())
    .slice(0, 6)
    .map((p) => p.trim().slice(0, 300));
}

const USER_PAYLOAD = (
  history: TranscriptEntry[],
  lastUtterance: string,
  language?: string,
  bestPlays?: string[]
) => {
  const approvedBestPlays = cleanBestPlays(bestPlays);
  return JSON.stringify({
    caller_language: language ?? "en",
    recent_transcript: history.slice(-10),
    latest_caller_utterance: lastUtterance,
    ...(approvedBestPlays.length
      ? {
          approved_best_plays: approvedBestPlays,
          best_plays_instruction:
            "Prefer these approved responses when the situation matches; otherwise answer normally.",
        }
      : {}),
  });
};

interface RawAi {
  should_respond?: boolean;
  title?: string;
  response?: string;
  follow_up?: string;
  escalate?: boolean;
}

function parseAiJson(content: string): AiAssist | null {
  const parsed = JSON.parse(content) as RawAi;
  if (!parsed.should_respond) return null;
  return {
    shouldRespond: true,
    title: parsed.title ?? "Suggested response",
    response: parsed.response ?? "",
    followUp: parsed.follow_up ?? "",
    escalate: Boolean(parsed.escalate),
  };
}

// Hard ceiling on any single LLM call. A hung request must never leak the
// pipeline's in-flight budget — before this, one stuck connection permanently
// consumed a slot (MAX_AI_IN_FLIGHT=2), silently killing AI assist mid-call.
const LLM_TIMEOUT_MS = 10_000;
const LLM_TIMEOUT_SUMMARY_MS = 20_000; // post-call: not latency-critical

/** Shared provider call. Returns the raw text content or null. */
async function callLlm(
  system: string,
  user: string,
  maxTokens: number,
  timeoutMs = LLM_TIMEOUT_MS
): Promise<string | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  if (config.llmProvider === "anthropic") {
    const res = await fetch(
      `${config.llmBaseUrl || "https://api.anthropic.com"}/v1/messages`,
      {
        method: "POST",
        signal,
        headers: {
          "x-api-key": config.llmApiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: config.llmModel || "claude-haiku-4-5",
          temperature: 0.2,
          max_tokens: maxTokens,
          // Prompt caching requires a byte-identical static prefix. Every caller
          // passes a constant system prompt; per-call variables (including
          // approved best plays) live only in the user payload.
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: user }],
        }),
      }
    );
    if (!res.ok) throw new Error(`LLM ${res.status}: ${await res.text().catch(() => "")}`);
    const data = (await res.json()) as { content?: { type: string; text?: string }[] };
    const text = data.content?.find((b) => b.type === "text")?.text;
    if (!text) return null;
    const m = text.match(/\{[\s\S]*\}/);
    return m ? m[0] : null;
  }

  const res = await fetch(
    `${config.llmBaseUrl || "https://api.openai.com/v1"}/chat/completions`,
    {
      method: "POST",
      signal,
      headers: {
        authorization: `Bearer ${config.llmApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: config.llmModel || "gpt-4o-mini",
        temperature: 0.2,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    }
  );
  if (!res.ok) throw new Error(`LLM ${res.status}: ${await res.text().catch(() => "")}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? null;
}

export async function assistWithAi(
  history: TranscriptEntry[],
  lastUtterance: string,
  language?: string,
  bestPlays?: string[]
): Promise<AiAssist | null> {
  if (!config.llmApiKey) return null;
  // Supervisor-promoted winning responses — the team's institutional knowledge.
  // They are per-call variables, so they stay in the user payload and the
  // cacheable Anthropic system prompt remains byte-identical across calls.
  const content = await callLlm(
    SYSTEM_PROMPT,
    USER_PAYLOAD(history, lastUtterance, language, bestPlays),
    320
  );
  if (!content) return null;
  try {
    return parseAiJson(content);
  } catch {
    return null;
  }
}

/**
 * Agent-initiated assist: the agent types a question mid-call ("how do I
 * explain contingency?"). Answers grounded in the live transcript — never
 * legal advice, always phrased as something the agent can say or do.
 */
const ASK_PROMPT = `You are the live-call assistant for Richard Harris Law Firm, a personal-injury intake team in Las Vegas. The INTAKE AGENT (not an attorney) is asking YOU for help during an active call.

Rules:
- Answer in 1–3 plain sentences the agent can act on immediately; keep "response" at most 25 words because agents cannot read more mid-call.
- If they ask what to say, give verbatim language in "response" that is warm, honest, and mirrors the caller's language (English/Spanish).
- Never state legal conclusions. Never quote fee percentages, never estimate case value or dollar amounts, never promise outcomes, and never state that the caller does or does not have a case. Route legal judgment to "the attorney will review that".
- If the question involves medical emergency, self-harm, criminal or immigration matters, or complaints about the firm — set escalate=true and tell the agent to bring in a supervisor.

Output ONLY JSON: {"should_respond": true, "title": "<3-6 word label>", "response": "<answer or verbatim language>", "follow_up": "<optional next intake question>", "escalate": bool}`;

export async function askAssistant(
  history: TranscriptEntry[],
  question: string,
  language?: string,
  bestPlays?: string[]
): Promise<AiAssist | null> {
  if (!config.llmApiKey) return null;
  const approvedBestPlays = cleanBestPlays(bestPlays);
  const content = await callLlm(
    ASK_PROMPT,
    JSON.stringify({
      caller_language: language ?? "en",
      recent_transcript: history.slice(-12),
      agent_question: question,
      ...(approvedBestPlays.length
        ? {
            approved_best_plays: approvedBestPlays,
            best_plays_instruction:
              "Prefer these approved responses when the situation matches; otherwise answer normally.",
          }
        : {}),
    }),
    320
  );
  if (!content) return null;
  try {
    const parsed = JSON.parse(content) as RawAi;
    return {
      shouldRespond: true,
      title: parsed.title ?? "Assistant",
      response: parsed.response ?? "",
      followUp: parsed.follow_up ?? "",
      escalate: Boolean(parsed.escalate),
    };
  } catch {
    return null;
  }
}

/**
 * Periodic intake-progress check: which standard fields has the call covered?
 * Runs every ~12s on finals; cheap (small payload) and latency-independent.
 */
export async function extractChecklist(
  history: TranscriptEntry[]
): Promise<ChecklistResult | null> {
  if (!config.llmApiKey || history.length < 2) return null;
  const window = history.slice(-60);
  // Use the full history's first timestamp even though only the last window is
  // serialized; otherwise long calls would misleadingly restart the clock at
  // the window boundary and make evidence timestamps incomparable.
  const transcriptStartedAt = earliestTranscriptAt(history);
  const content = await callLlm(
    CHECKLIST_PROMPT,
    JSON.stringify({
      transcript_format: "lines: [mm:ss] speaker: text; mm:ss is approximate elapsed time since call_reference_time_iso when available",
      ...promptCallContext(transcriptStartedAt),
      transcript: serializeTranscriptForPrompt(window, transcriptStartedAt),
    }),
    500
  );
  if (!content) return null;
  try {
    const parsed = JSON.parse(content) as {
      covered?: Record<string, string>;
      fields?: Record<string, string>;
      nudges?: { kind?: string; text?: string }[];
      flags?: { label?: string; severity?: string }[];
    };
    if (!isRecord(parsed.covered)) return null;
    const covered: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.covered)) {
      if (key.trim() && typeof value === "string") covered[key.trim().slice(0, 80)] = value.trim().slice(0, 120);
    }
    const flags: CallFlag[] = Array.isArray(parsed.flags)
      ? parsed.flags
          .filter((f) => f && typeof f.label === "string" && f.label.trim())
          .slice(0, 3)
          .map((f) => ({
            label: f.label!.trim().slice(0, 80),
            severity: f.severity === "alert" ? ("alert" as const) : ("info" as const),
          }))
      : [];
    const fields = cleanFields(parsed.fields);
    const nudges: CallNudge[] = Array.isArray(parsed.nudges)
      ? parsed.nudges
          .filter((n) => n && typeof n.text === "string" && n.text.trim())
          .slice(0, 1)
          .map((n) => ({
            kind: n.kind === "empathy" || n.kind === "compliance" ? n.kind : ("followup" as const),
            text: n.text!.trim().slice(0, 100),
          }))
      : [];
    return { covered, flags, fields, nudges };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function cleanFields(value: unknown, maxLen = 120): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!isRecord(value)) return fields;
  for (const [key, raw] of Object.entries(value)) {
    const cleaned = cleanString(raw, maxLen);
    // "not stated" is useful narrative shorthand, but it is not a concrete
    // lead-sheet value and must not overwrite a live extraction in the merge.
    if (cleaned && cleaned.toLowerCase() !== "not stated") fields[key.slice(0, 80)] = cleaned;
  }
  return fields;
}

function cleanStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanString(item, maxLen))
    .filter((item): item is string => Boolean(item))
    .slice(0, maxItems);
}

function cleanCommitments(value: unknown): CallCommitment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter(isRecord)
    .map((item) => {
      const rawWho = cleanString(item.who, 20)?.toLowerCase();
      const who = rawWho === "agent" || rawWho === "caller" ? rawWho : undefined;
      const text = cleanString(item.text, 180);
      return who && text ? { who, text } : undefined;
    })
    .filter((item): item is CallCommitment => Boolean(item))
    .slice(0, 8);
}

function cleanNextStep(value: unknown): CallNextStep | undefined {
  if (!isRecord(value)) return undefined;
  const action = cleanString(value.action, 160);
  const owner = cleanString(value.owner, 60);
  const when = cleanString(value.when, 80);
  // An explicitly empty object is meaningful model output: no agreed next step.
  return { action: action ?? "", owner: owner ?? "", when: when ?? "" };
}

/** Post-call wrap: summary + structured fields + key moments for case notes. */
export async function summarizeCall(
  history: TranscriptEntry[]
): Promise<CallSummary | null> {
  if (!config.llmApiKey || history.length === 0) return null;
  const transcriptStartedAt = earliestTranscriptAt(history);
  const content = await callLlm(
    SUMMARY_PROMPT,
    JSON.stringify({
      transcript_format: "lines: [mm:ss] speaker: text; mm:ss is approximate elapsed time since call_reference_time_iso when available",
      ...promptCallContext(transcriptStartedAt),
      transcript: serializeTranscriptForPrompt(history, transcriptStartedAt),
    }),
    800,
    LLM_TIMEOUT_SUMMARY_MS
  );
  if (!content) return null;
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const summary = cleanString(parsed.summary, 450);
    if (!summary) return null;
    const rawSentiment = cleanString(parsed.sentiment, 20)?.toLowerCase();
    const sentiment =
      rawSentiment === "positive" ||
      rawSentiment === "neutral" ||
      rawSentiment === "distressed" ||
      rawSentiment === "frustrated"
        ? rawSentiment
        : undefined;
    return {
      summary,
      fields: cleanFields(parsed.fields),
      keyMoments: cleanStringArray(parsed.key_moments, 4, 140),
      coaching: cleanString(parsed.coaching, 140),
      commitments: cleanCommitments(parsed.commitments),
      nextStep: cleanNextStep(parsed.next_step),
      sentiment,
      askMade: typeof parsed.ask_made === "boolean" ? parsed.ask_made : undefined,
      urgent: typeof parsed.urgent === "boolean" ? parsed.urgent : undefined,
    };
  } catch {
    return null;
  }
}
