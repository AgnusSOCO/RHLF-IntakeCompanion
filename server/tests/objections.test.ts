import { describe, it, expect } from "vitest";
import { ObjectionEngine } from "../src/assist/objections";

function makeEngine(): ObjectionEngine {
  const engine = new ObjectionEngine();
  engine.load();
  return engine;
}

describe("ObjectionEngine.detect", () => {
  it("matches the cost objection in English", () => {
    const engine = makeEngine();
    const hit = engine.detect("I mean, how much does it cost to even talk to you?", "en");
    expect(hit).toBeDefined();
    expect(hit!.objectionId).toBe("cost");
    expect(hit!.response.length).toBeGreaterThan(0);
    expect(hit!.kind).toBe("objection");
  });

  it("matches Spanish objections and answers in Spanish", () => {
    const engine = makeEngine();
    const hit = engine.detect("es que no puedo pagar un abogado ahora", "es");
    expect(hit).toBeDefined();
    expect(hit!.objectionId).toBe("cost");
    expect(hit!.language).toBe("es");
    expect(hit!.response).toMatch(/costo|pagar/i);
  });

  it("matches case-insensitively", () => {
    const engine = makeEngine();
    const hit = engine.detect("I NEED TO THINK ABOUT IT first", "en");
    expect(hit).toBeDefined();
    expect(hit!.objectionId).toBe("think");
  });

  it("respects the per-entry cooldown", () => {
    const engine = makeEngine();
    const first = engine.detect("how much does it cost?", "en");
    expect(first).toBeDefined();
    const second = engine.detect("but really, how much does it cost?", "en");
    expect(second).toBeUndefined(); // same entry within 45s cooldown
  });

  it("returns undefined for routine intake answers", () => {
    const engine = makeEngine();
    expect(engine.detect("my name is Maria Garcia", "en")).toBeUndefined();
    expect(engine.detect("it happened on flamingo road", "en")).toBeUndefined();
  });
});

describe("ObjectionEngine.flagQuestion", () => {
  it("flags unmatched English questions", () => {
    const engine = makeEngine();
    const flagged = engine.flagQuestion("What happens if the other driver has no insurance?", "en");
    expect(flagged).toBeDefined();
    expect(flagged!.kind).toBe("question");
    expect(flagged!.escalate).toBe(true);
  });

  it("flags unmatched Spanish questions", () => {
    const engine = makeEngine();
    const flagged = engine.flagQuestion("Qué pasa si el otro conductor no tiene seguro?", "es");
    expect(flagged).toBeDefined();
  });

  it("does not flag plain statements", () => {
    const engine = makeEngine();
    expect(engine.flagQuestion("the light was green when I crossed", "en")).toBeUndefined();
  });

  it("rate-limits repeated unmatched questions", () => {
    const engine = makeEngine();
    expect(engine.flagQuestion("What is a contingency fee exactly?", "en")).toBeDefined();
    expect(engine.flagQuestion("And what about court costs?", "en")).toBeUndefined();
  });
});
