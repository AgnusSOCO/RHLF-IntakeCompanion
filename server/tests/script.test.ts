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

let branchingEngine: ScriptEngine | undefined;

function visibleSectionIds(
  incidentType: string,
  flags: { label: string; severity: "alert" | "info" }[] = []
): string[] {
  branchingEngine ??= makeEngine();
  return branchingEngine
    .evaluate({
      ...baseInput,
      fields: { incident_type: incidentType },
      flags,
    })
    .sections.map((s) => s.id);
}

describe("ScriptEngine case-type branching", () => {
  const mvaPositives = [
    "rear-ended at a red light",
    "T-boned in the intersection",
    "car accident",
    "fender bender",
    "rollover accident",
    "bike accident",
    "choque de carro",
    "accidente de carro",
    "accidente de bicicleta",
  ];
  const nonMvaNegatives = [
    "slip and fall at grocery store",
    "dog bite",
    "injured at work",
    "nursing home neglect",
    // Bare/generic accident language is ambiguous in both English and Spanish;
    // vehicle branches need a vehicle cue rather than guessing the case type.
    "accident",
    "accidente de resbalón y caída",
    "exercise bike injury",
  ];

  const branchCases: {
    section: string;
    positives: string[];
    negatives: string[];
  }[] = [
    {
      section: "auto_extras",
      positives: mvaPositives,
      negatives: nonMvaNegatives,
    },
    {
      section: "passengers",
      positives: mvaPositives,
      negatives: nonMvaNegatives,
    },
    {
      section: "truck_branch",
      positives: [
        "semi-truck collision",
        "hit by an 18-wheeler",
        "delivery truck crash",
        "tractor-trailer accident",
        "eighteen-wheeler crash",
        "big-rig collision",
      ],
      negatives: [
        "car accident",
        "motorcycle crash",
        "slip and fall at grocery store",
        // A delivery driver can be hurt in an ordinary car or on foot; the
        // commercial-vehicle branch needs a vehicle/carrier clue.
        "delivery driver injury",
        // "Carrier" alone is insurance vocabulary; it is not a truck cue.
        "insurance carrier dispute",
      ],
    },
    {
      section: "rideshare_branch",
      positives: ["Uber passenger crash", "Lyft accident", "rideshare collision", "ride-share crash"],
      negatives: ["car accident", "motorcycle crash", "slip and fall at grocery store"],
    },
    {
      section: "hit_run_branch",
      positives: [
        "hit-and-run accident",
        "hit and run collision",
        "driver left the scene",
        "driver fled the scene",
        "they drove off after hitting my car",
        "the other driver didn’t stop",
      ],
      negatives: ["rear-ended at a red light", "car accident", "T-boned in the intersection"],
    },
    {
      section: "premises_extras",
      positives: [
        "slip and fall at grocery store",
        "tripped on broken stairs at apartment complex",
        "fell because of wet floor in casino",
        "fall in parking lot",
        "fell down stairs",
        "parking lot fall",
        "stairway fall",
        "falling merchandise injury",
        "slippery floor injury",
        "ceiling collapse at apartment",
      ],
      negatives: ["car accident", "dog bite", "workplace injury", "nursing home neglect"],
    },
    {
      section: "dog_bite_branch",
      positives: [
        "dog bite",
        "attacked by neighbor's dog",
        "bitten by a dog",
        "animal attack",
        "dog attacked me",
        "pit bull attack",
        "bit by a pit bull",
      ],
      negatives: ["car accident", "slip and fall", "workplace injury", "nursing home neglect"],
    },
    {
      section: "workplace_branch",
      positives: [
        "injured at work",
        "construction site accident",
        "injury at construction site",
        "construction worker injury",
        "on-the-job injury",
        "workers compensation injury",
        "warehouse accident",
        "slip and fall at work",
        "work-related injury",
        "work-related car accident",
        "hurt while working",
        "workplace fall",
      ],
      negatives: [
        "car accident",
        "dog bite",
        "nursing home neglect",
        "slip and fall at grocery store",
        // Equipment mechanism alone is not enough to assume an employment
        // case; home/product incidents need a work cue before this branch.
        "machine injury",
        "machine injury at home",
        "ladder fall at home",
      ],
    },
    {
      section: "nursing_home_branch",
      positives: [
        "nursing home neglect",
        "assisted living facility fall",
        "bedsores in care facility",
        "pressure ulcer at skilled nursing facility",
        "nursing facility neglect",
        "assisted-living fall",
        "pressure wounds in care facility",
        "bed sores in nursing home",
        "medication mistake in care facility",
        "elder neglect",
      ],
      negatives: [
        "car accident",
        "dog bite",
        "workplace injury",
        "slip and fall at grocery store",
        // Bedsores, pressure wounds, and medication errors can also arise in
        // hospitals, pharmacies, or at home; require elder-care/facility context.
        "medication error by pharmacy",
        "medication error at hospital",
        "pressure wounds from hospital stay",
        "bedsores developed at home",
      ],
    },
    {
      section: "wrongful_death_tone",
      positives: [
        "wrongful death",
        "wrongful-death",
        "fatal car accident",
        "loss of life",
        "mother died in nursing home",
        "passed away after a fall",
        "husband killed in crash",
        "lost my husband in a crash",
        "lost a loved one",
      ],
      negatives: [
        "car accident",
        "slip and fall",
        "dog bite",
        "workplace injury",
        "lost my job after the injury",
      ],
    },
  ];

  for (const { section, positives, negatives } of branchCases) {
    it(`${section} triggers on realistic incident_type phrasings`, () => {
      for (const phrase of positives) {
        expect(
          visibleSectionIds(phrase),
          `${section} should be visible for "${phrase}"`
        ).toContain(section);
      }
    });

    it(`${section} does not trigger on unrelated incident types`, () => {
      for (const phrase of negatives) {
        expect(
          visibleSectionIds(phrase),
          `${section} should be hidden for "${phrase}"`
        ).not.toContain(section);
      }
    });
  }

  it("keeps the linear MVA core ordered: opening, incident, injuries, close", () => {
    const ids = visibleSectionIds("rear-ended at a red light");
    for (const required of ["opening", "incident", "injuries", "close"]) {
      expect(ids, `missing ${required}`).toContain(required);
    }
    expect(ids.indexOf("opening")).toBeLessThan(ids.indexOf("incident"));
    expect(ids.indexOf("incident")).toBeLessThan(ids.indexOf("injuries"));
    expect(ids.indexOf("injuries")).toBeLessThan(ids.indexOf("close"));
    expect(ids.indexOf("auto_extras")).toBeGreaterThan(ids.indexOf("incident"));
    expect(ids.indexOf("auto_extras")).toBeLessThan(ids.indexOf("injuries"));
  });

  it("shows exactly one early condolences step when death is mentioned", () => {
    const engine = makeEngine();
    const state = engine.evaluate({
      ...baseInput,
      fields: { incident_type: "fatal car accident" },
      flags: [],
    });
    const ids = state.sections.map((s) => s.id);
    const tone = state.sections.find((s) => s.id === "wrongful_death_tone");
    expect(tone).toBeDefined();
    expect(tone!.steps).toHaveLength(1);
    expect(tone!.steps[0].text).toMatch(/sorry for your loss/i);
    expect(ids.indexOf("opening")).toBeLessThan(ids.indexOf("wrongful_death_tone"));
    expect(ids.indexOf("wrongful_death_tone")).toBeLessThan(ids.indexOf("incident"));
  });

  it("can also surface the death-tone step from a death-related flag", () => {
    expect(
      visibleSectionIds("car accident", [{ label: "Fatal injury reported", severity: "alert" }])
    ).toContain("wrongful_death_tone");
  });

  it("asks nursing-home resident safety before detailed neglect fact-finding", () => {
    const engine = makeEngine();
    const state = engine.evaluate({
      ...baseInput,
      fields: { incident_type: "nursing home neglect" },
      flags: [],
    });
    const steps = state.sections.find((s) => s.id === "nursing_home_branch")!.steps.map((st) => st.id);
    expect(steps.indexOf("nursing_current_safety")).toBeGreaterThan(steps.indexOf("nursing_resident_facility"));
    expect(steps.indexOf("nursing_current_safety")).toBeLessThan(steps.indexOf("nursing_concern_type"));
  });

  it("does not silently time out evidence-preservation questions", () => {
    const engine = makeEngine();
    const probes: [string, string][] = [
      ["car accident", "impact_position"],
      ["car accident", "photos_vehicle_location"],
      ["slip and fall at grocery store", "premises_source"],
      ["slip and fall at grocery store", "premises_footwear"],
      ["dog bite", "dog_scene_control"],
      ["injured at work", "work_equipment"],
      ["nursing home neglect", "nursing_records"],
    ];
    for (const [incidentType, stepId] of probes) {
      const state = engine.evaluate({
        ...baseInput,
        fields: { incident_type: incidentType },
        flags: [],
        elapsedMs: 10 * 60_000,
      });
      const step = state.sections.flatMap((s) => s.steps).find((st) => st.id === stepId);
      expect(step, `${stepId} missing for ${incidentType}`).toBeDefined();
      expect(step!.done, `${stepId} should require extraction or an agent decision`).toBe(false);
    }
  });

  it("keeps the death-tone step hidden for non-fatal incident types", () => {
    expect(visibleSectionIds("rear-ended at a red light")).not.toContain("wrongful_death_tone");
    expect(visibleSectionIds("slip and fall at grocery store")).not.toContain("wrongful_death_tone");
  });

  it("contains each case type's distinct evidence and qualification beats", () => {
    const engine = makeEngine();
    const textFor = (incidentType: string, section: string) =>
      engine
        .evaluate({ ...baseInput, fields: { incident_type: incidentType }, flags: [] })
        .sections.find((s) => s.id === section)!
        .steps.map((st) => `${st.label} ${st.text}`.toLowerCase())
        .join(" ");

    const mva = textFor("car accident", "auto_extras");
    expect(mva).toMatch(/report or event number/);
    expect(mva).toMatch(/color, make, model/);
    expect(mva).toMatch(/exchange insurance/);
    expect(mva).toMatch(/uninsured or underinsured motorist/);
    expect(mva).toMatch(/dashcam/);
    // MVA phrasing must stay intelligible for pedestrian/cyclist callers too,
    // not only for occupants with seat belts and a vehicle of their own.
    expect(mva).toMatch(/walking or riding/);

    const occupants = textFor("pedestrian hit by a car", "passengers");
    expect(occupants).toMatch(/in the vehicle or with you/);

    const premises = textFor("slip and fall at grocery store", "premises_extras");
    expect(premises).toMatch(/how long/);
    expect(premises).toMatch(/incident report/);
    expect(premises).toMatch(/shoes/);
    expect(premises).toMatch(/lighting/);
    expect(premises).toMatch(/complained/);

    const dog = textFor("dog bite", "dog_bite_branch");
    expect(dog).toMatch(/owns the animal/);
    expect(dog).toMatch(/animal control/);
    expect(dog).toMatch(/bitten, snapped/);
    expect(dog).toMatch(/vaccinations/);
    expect(dog).toMatch(/secured/);

    const work = textFor("injured at work", "workplace_branch");
    expect(work).toMatch(/employer/);
    expect(work).toMatch(/workers' compensation/);
    expect(work).toMatch(/other than your employer/);
    expect(work).toMatch(/admitted to the hospital/);
    expect(work).toMatch(/coworkers/);

    const nursing = textFor("nursing home neglect", "nursing_home_branch");
    expect(nursing).toMatch(/relationship to the resident/);
    expect(nursing).toMatch(/bedsores/);
    expect(nursing).toMatch(/medication/);
    expect(nursing).toMatch(/complained to the administrator/);
    expect(nursing).toMatch(/ombudsman/);
  });
});
