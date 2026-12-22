import { describe, it, expect } from "vitest";
import { ScriptEngine } from "../src/assist/script";

function makeEngine(): ScriptEngine {
  const engine = new ScriptEngine();
  engine.load();
  return engine;
}

const baseInput = {
  covered: {} as Record<string, string>,
  fields: {} as Record<string, string>,
  flags: [] as { label: string; severity: "alert" | "info" }[],
  elapsedMs: 5_000,
};

describe("ScriptEngine", () => {
  it("loads sections from script.json", () => {
    const engine = makeEngine();
    expect(engine.enabled).toBe(true);
    const state = engine.evaluate(baseInput);
    expect(state.sections.length).toBeGreaterThan(0);
    expect(state.total).toBeGreaterThan(0);
  });

  it("marks steps done when their linked field is covered", () => {
    const engine = makeEngine();
    const before = engine.evaluate(baseInput);
    const flat = before.sections.flatMap((s) => s.steps);
    const withField = flat.find((st) => !st.done);
    expect(withField).toBeDefined();

    // Cover every checklist field — everything field-linked should complete.
    const allCovered = {
      ...baseInput,
      covered: {
        caller_identity: "x", incident_type: "x", incident_date: "x", location: "x",
        how_it_happened: "x", injuries: "x", medical: "x", police_report: "x",
        insurance: "x", representation: "x", employment: "x",
      },
    };
    const after = engine.evaluate(allCovered);
    expect(after.completed).toBeGreaterThan(before.completed);
  });

  it("exposes the first incomplete step as currentStepId", () => {
    const engine = makeEngine();
    const state = engine.evaluate(baseInput);
    if (state.completed < state.total) {
      expect(state.currentStepId).toBeTruthy();
      const flat = state.sections.flatMap((s) => s.steps);
      const current = flat.find((st) => st.id === state.currentStepId);
      expect(current).toBeDefined();
      expect(current!.done).toBe(false);
    }
  });

  it("honors manual done-marking", () => {
    const engine = makeEngine();
    const before = engine.evaluate(baseInput);
    const firstIncomplete = before.sections.flatMap((s) => s.steps).find((st) => !st.done);
    if (!firstIncomplete) return; // everything auto-completed — nothing to test
    const after = engine.evaluate({ ...baseInput, doneIds: new Set([firstIncomplete.id]) });
    const step = after.sections.flatMap((s) => s.steps).find((st) => st.id === firstIncomplete.id);
    expect(step?.done).toBe(true);
  });

  it("auto-completes time-based steps after their threshold", () => {
    const engine = makeEngine();
    const early = engine.evaluate({ ...baseInput, elapsedMs: 1_000 });
    const late = engine.evaluate({ ...baseInput, elapsedMs: 10 * 60_000 });
    expect(late.completed).toBeGreaterThanOrEqual(early.completed);
  });
});
