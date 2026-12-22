import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "../src/assist/ai";
import { INTAKE_CHECKLIST } from "../src/assist/checklist";

// config.ts snapshots env at module-import time, so set these before the dynamic import below.
const originalLlmEnv = {
  LLM_PROVIDER: process.env.LLM_PROVIDER,
  LLM_API_KEY: process.env.LLM_API_KEY,
  LLM_BASE_URL: process.env.LLM_BASE_URL,
  LLM_MODEL: process.env.LLM_MODEL,
};
process.env.LLM_PROVIDER = "anthropic";
process.env.LLM_API_KEY = "test-anthropic-key";
process.env.LLM_BASE_URL = "https://anthropic.example.test";
process.env.LLM_MODEL = "claude-haiku-4-5";

type AiModule = typeof import("../src/assist/ai");
let ai: AiModule;

const fetchMock = vi.fn();

beforeAll(async () => {
  ai = await import("../src/assist/ai");
});

afterAll(() => {
  for (const [key, value] of Object.entries(originalLlmEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function queueAnthropicResponse(modelOutput: unknown): void {
  const text = typeof modelOutput === "string" ? modelOutput : JSON.stringify(modelOutput);
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ content: [{ type: "text", text }] }),
    text: async () => "",
  } as unknown as Response);
}

function queueOpenAiResponse(modelOutput: unknown): void {
  const text = typeof modelOutput === "string" ? modelOutput : JSON.stringify(modelOutput);
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ choices: [{ message: { content: text } }] }),
    text: async () => "",
  } as unknown as Response);
}

function lastCall(): { url: string; init: RequestInit; body: Record<string, any> } {
  expect(fetchMock).toHaveBeenCalled();
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body)) as Record<string, any> };
}

function allBodies(): Record<string, any>[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

const assistOutput = {
  should_respond: true,
  title: "Cost concern",
  response: "The consultation is free, and the attorney can review your options.",
  follow_up: "Would you like to schedule that review?",
  escalate: false,
};

const transcript: TranscriptEntry[] = [
  { speaker: "agent", text: "Thanks for calling Richard Harris Law Firm.", at: 1_700_000_000_000 },
  { speaker: "caller", text: "I was rear-ended and my back hurts.", at: 1_700_000_003_000 },
];

describe("AI assist Anthropic request shape", () => {
  it("sends system as a cache_control ephemeral block and passes an AbortSignal", async () => {
    queueAnthropicResponse(assistOutput);

    const result = await ai.assistWithAi(transcript, "How much does this cost?", "en");

    expect(result?.shouldRespond).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init, body } = lastCall();
    expect(url).toBe("https://anthropic.example.test/v1/messages");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Array.isArray(body.system)).toBe(true);
    expect(body.system).toHaveLength(1);
    expect(body.system[0].type).toBe("text");
    expect(typeof body.system[0].text).toBe("string");
    expect(body.system[0].cache_control).toEqual({ type: "ephemeral" });
  });

  it("keeps the system prompt byte-identical across different bestPlays", async () => {
    queueAnthropicResponse(assistOutput);
    queueAnthropicResponse(assistOutput);

    await ai.assistWithAi(transcript, "How much does this cost?", "en", ["Use empathy first."]);
    await ai.assistWithAi(transcript, "How much does this cost?", "en", ["A completely different approved play."]);

    const [first, second] = allBodies();
    expect(first.system[0].text).toBe(second.system[0].text);
    expect(JSON.stringify(first.system)).toBe(JSON.stringify(second.system));
  });

  it("moves bestPlays into the user payload instead of the system prompt", async () => {
    queueAnthropicResponse(assistOutput);
    const play = "I understand. The consultation is free, and the attorney can review the details.";

    await ai.assistWithAi(transcript, "How much does this cost?", "en", [play]);

    const { body } = lastCall();
    const userPayload = JSON.parse(body.messages[0].content) as Record<string, any>;
    expect(userPayload.approved_best_plays).toEqual([play]);
    expect(userPayload.best_plays_instruction).toContain("Prefer these approved responses");
    expect(body.system[0].text).not.toContain(play);
    expect(body.system[0].text).not.toContain("Approved responses that have worked well");
  });

  it("also keeps askAssistant bestPlays out of the system prompt", async () => {
    queueAnthropicResponse(assistOutput);
    queueAnthropicResponse(assistOutput);
    const play = "Offer to bring in a supervisor when the caller is upset.";

    await ai.askAssistant(transcript, "What should I say?", "en", [play]);
    await ai.askAssistant(transcript, "What should I say?", "en", ["A different approved play entirely."]);

    const [first, second] = allBodies();
    const userPayload = JSON.parse(first.messages[0].content) as Record<string, any>;
    expect(userPayload.approved_best_plays).toEqual([play]);
    expect(first.system[0].text).not.toContain(play);
    expect(first.system[0].text).toBe(second.system[0].text);
  });

  it("keeps the OpenAI-compatible branch on scalar system messages", async () => {
    let openAiCall: ReturnType<typeof lastCall> | undefined;
    process.env.LLM_PROVIDER = "openai";
    process.env.LLM_BASE_URL = "https://openai.example.test/v1";
    process.env.LLM_MODEL = "gpt-4o-mini";
    vi.resetModules();
    try {
      const openAiModule = await import("../src/assist/ai");
      queueOpenAiResponse(assistOutput);
      await openAiModule.assistWithAi(transcript, "How much does this cost?", "en");
      openAiCall = lastCall();
    } finally {
      process.env.LLM_PROVIDER = "anthropic";
      process.env.LLM_BASE_URL = "https://anthropic.example.test";
      process.env.LLM_MODEL = "claude-haiku-4-5";
      vi.resetModules();
    }

    expect(openAiCall?.url).toBe("https://openai.example.test/v1/chat/completions");
    expect(openAiCall?.body.model).toBe("gpt-4o-mini");
    expect(openAiCall?.body.system).toBeUndefined();
    expect(openAiCall?.body.messages[0].role).toBe("system");
    expect(typeof openAiCall?.body.messages[0].content).toBe("string");
  });
});

describe("serializeTranscriptForPrompt", () => {
  it("produces mm:ss-relative lines and omits timestamps when unavailable", () => {
    const start = 1_700_000_000_000;
    const serialized = ai.serializeTranscriptForPrompt(
      [
        { speaker: "agent", text: "Hello", at: start },
        { speaker: "caller", text: "I was hit", at: start + 65_000 },
        { speaker: "caller", text: "No timestamp on this line" },
      ],
      start
    );

    expect(serialized.split("\n")).toEqual([
      "[00:00] agent: Hello",
      "[01:05] caller: I was hit",
      "caller: No timestamp on this line",
    ]);
  });

  it("omits the prefix when callStartedAt is not provided", () => {
    expect(
      ai.serializeTranscriptForPrompt([{ speaker: "caller", text: "hello", at: 1_700_000_000_000 }])
    ).toBe("caller: hello");
  });
});

describe("summarizeCall parsing", () => {
  it("parses commitments, next_step, sentiment, ask_made, and urgent additively", async () => {
    queueAnthropicResponse({
      summary: "Maria reported a rear-end collision. She described back pain and treatment.",
      fields: { caller_name: "Maria Garcia", incident_type: "rear-end collision" },
      key_moments: ["[00:03] Caller described back pain"],
      coaching: "Good empathy; confirm the callback number next time",
      commitments: [
        { who: "agent", text: "I will email you the retainer today" },
        { who: "caller", text: "I can come in Tuesday morning" },
      ],
      next_step: { action: "email the retainer", owner: "agent", when: "today" },
      sentiment: "distressed",
      ask_made: true,
      urgent: true,
    });

    const result = await ai.summarizeCall(transcript);

    expect(result).toMatchObject({
      summary: "Maria reported a rear-end collision. She described back pain and treatment.",
      fields: { caller_name: "Maria Garcia", incident_type: "rear-end collision" },
      keyMoments: ["[00:03] Caller described back pain"],
      commitments: [
        { who: "agent", text: "I will email you the retainer today" },
        { who: "caller", text: "I can come in Tuesday morning" },
      ],
      nextStep: { action: "email the retainer", owner: "agent", when: "today" },
      sentiment: "distressed",
      askMade: true,
      urgent: true,
    });

    const { body } = lastCall();
    const userPayload = JSON.parse(body.messages[0].content) as Record<string, any>;
    expect(userPayload.transcript).toContain("[00:00] agent: Thanks for calling");
    expect(userPayload.transcript).toContain("[00:03] caller: I was rear-ended");
    expect(body.system[0].text).toContain('"commitments"');
    expect(body.system[0].text).toContain('"next_step"');
    expect(body.system[0].text).toContain('"ask_made"');
  });

  it("tolerates missing new summary fields", async () => {
    queueAnthropicResponse({
      summary: "Caller reported a collision.",
      fields: {},
      key_moments: [],
    });

    const result = await ai.summarizeCall(transcript);

    expect(result?.summary).toBe("Caller reported a collision.");
    expect(result?.commitments).toBeUndefined();
    expect(result?.nextStep).toBeUndefined();
    expect(result?.sentiment).toBeUndefined();
    expect(result?.askMade).toBeUndefined();
    expect(result?.urgent).toBeUndefined();
  });

  it("preserves an explicitly empty next_step object as the empty state", async () => {
    queueAnthropicResponse({
      summary: "Caller asked questions but no next step was agreed.",
      fields: {},
      key_moments: [],
      next_step: { action: "", owner: "", when: "" },
    });

    const result = await ai.summarizeCall(transcript);

    expect(result?.nextStep).toEqual({ action: "", owner: "", when: "" });
  });

  it("sanitizes malformed commitment entries without keeping them", async () => {
    queueAnthropicResponse({
      summary: "Caller reported a collision.",
      fields: {},
      key_moments: [],
      commitments: [
        { who: "witness", text: "invalid speaker" },
        { who: "agent", text: "I will call you tomorrow" },
      ],
    });

    const result = await ai.summarizeCall(transcript);

    expect(result?.commitments).toEqual([{ who: "agent", text: "I will call you tomorrow" }]);
  });

  it("caps summary arrays and string lengths defensively", async () => {
    queueAnthropicResponse({
      summary: "Caller reported a collision.",
      fields: { caller_name: "N".repeat(180) },
      key_moments: ["one", "two", "three", "four", "five", "six"],
      coaching: "C".repeat(180),
      commitments: Array.from({ length: 10 }, (_, i) => ({
        who: i % 2 ? "caller" : "agent",
        text: `commitment ${i}`,
      })),
    });

    const result = await ai.summarizeCall(transcript);

    expect(result?.keyMoments).toEqual(["one", "two", "three", "four"]);
    expect(result?.commitments).toHaveLength(8);
    expect(result?.fields.caller_name).toHaveLength(120);
    expect(result?.coaching).toHaveLength(140);
  });
});

describe("intake checklist additions", () => {
  it("appends opposing party and insurer contact without reordering existing items", () => {
    expect(INTAKE_CHECKLIST.map((item) => item.id)).toEqual([
      "caller_identity",
      "incident_type",
      "incident_date",
      "location",
      "how_it_happened",
      "injuries",
      "medical",
      "police_report",
      "insurance",
      "representation",
      "employment",
      "opposing_party",
      "insurance_contact",
    ]);
    expect(INTAKE_CHECKLIST.at(-2)?.label).toBe("Other party name");
    expect(INTAKE_CHECKLIST.at(-1)?.label).toBe("Insurer contact");
  });
});

describe("extractChecklist parsing", () => {
  it("passes through the expanded extraction fields and new coverage ids", async () => {
    const expandedFields = {
      opposing_party: "John Smith",
      adjuster_contacted: "yes — GEICO adjuster called",
      recorded_statement_given: "yes — to GEICO yesterday",
      signed_anything: "yes — a medical authorization",
      settlement_offer: "yes — $2,500",
      release_signed: "no",
      other_occupants: "2 — Ana and Luis",
      preferred_channel: "text",
      consent_to_text: "consent",
      caller_language_preference: "Spanish",
      employer: "ABC Construction",
      treatment_status: "currently treating",
    };
    queueAnthropicResponse({
      covered: {
        opposing_party: "John Smith named",
        insurance_contact: "GEICO adjuster called",
      },
      fields: expandedFields,
      nudges: [],
      flags: [],
    });

    const result = await ai.extractChecklist(transcript);

    expect(result?.covered.opposing_party).toBe("John Smith named");
    expect(result?.covered.insurance_contact).toBe("GEICO adjuster called");
    expect(result?.fields).toMatchObject(expandedFields);

    const { body } = lastCall();
    const userPayload = JSON.parse(body.messages[0].content) as Record<string, any>;
    expect(userPayload.transcript).toContain("[00:00] agent:");
    expect(userPayload.transcript).toContain("[00:03] caller:");
    expect(userPayload.call_reference_time_iso).toBe("2023-11-14T22:13:20.000Z");
    expect(userPayload.call_date_local).toBe("2023-11-14");
    for (const field of Object.keys(expandedFields)) {
      expect(body.system[0].text).toContain(`"${field}"`);
    }
  });
});

describe("malformed LLM output", () => {
  it("returns null without throwing when the model emits invalid JSON", async () => {
    queueAnthropicResponse('{"summary":"broken",}');

    await expect(ai.summarizeCall(transcript)).resolves.toBeNull();
  });

  it("returns null without throwing when assist output is invalid JSON", async () => {
    queueAnthropicResponse('{"should_respond":true,}');

    await expect(ai.assistWithAi(transcript, "Will I win?")).resolves.toBeNull();
  });
});
