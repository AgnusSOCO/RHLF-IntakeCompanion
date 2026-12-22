import { describe, it, expect } from "vitest";
import { computeCaseScore, flagKey, inferIncidentDate, solClock } from "../src/assist/score";

const NOW = new Date("2026-12-22T12:00:00Z");

describe("inferIncidentDate", () => {
  it("parses ISO dates", () => {
    expect(inferIncidentDate("2026-11-05", NOW)).toBe("2026-11-05");
  });

  it("parses US slash dates", () => {
    expect(inferIncidentDate("11/05/2026", NOW)).toBe("2026-11-05");
    expect(inferIncidentDate("11/05/26", NOW)).toBe("2026-11-05");
  });

  it("resolves relative durations", () => {
    expect(inferIncidentDate("about 2 weeks ago", NOW)).toBe("2026-12-08");
    expect(inferIncidentDate("a month ago", NOW)).toBe("2026-11-22");
    expect(inferIncidentDate("three days ago", NOW)).toBe("2026-12-19");
  });

  it("resolves yesterday and last week", () => {
    expect(inferIncidentDate("yesterday", NOW)).toBe("2026-12-21");
    expect(inferIncidentDate("last week", NOW)).toBe("2026-12-15");
  });

  it("resolves month names with most-recent-occurrence semantics", () => {
    // December 5 in a December 22 "now" → this year.
    expect(inferIncidentDate("December 5th", NOW)).toBe("2026-12-05");
    // January in December "now" → this year (Jan already passed).
    expect(inferIncidentDate("January 10th", NOW)).toBe("2026-01-10");
    // December 28 hasn't happened yet this year → last year.
    expect(inferIncidentDate("December 28th", NOW)).toBe("2025-12-28");
  });

  it("returns undefined for vague timing", () => {
    expect(inferIncidentDate("a while back", NOW)).toBeUndefined();
    expect(inferIncidentDate("", NOW)).toBeUndefined();
    expect(inferIncidentDate(undefined, NOW)).toBeUndefined();
  });
});

describe("solClock", () => {
  it("computes a 2-year deadline from the incident date", () => {
    const sol = solClock("2026-06-01");
    expect(sol?.deadline).toBe("2028-06-01");
    expect(sol?.status).toBe("open");
  });

  it("marks expired deadlines", () => {
    const sol = solClock("2020-01-01");
    expect(sol?.status).toBe("expired");
    expect(sol?.daysLeft).toBeLessThan(0);
  });

  it("marks critical windows under 90 days", () => {
    // Incident ~23 months ago → deadline within ~30 days.
    const incident = new Date(Date.now() - 700 * 86400e3).toISOString().slice(0, 10);
    const sol = solClock(incident);
    expect(sol?.status).toBe("critical");
  });

  it("falls back to free-text inference when ISO is missing", () => {
    const sol = solClock("", "about a month ago");
    expect(sol).toBeDefined();
    expect(sol?.status).toBe("open");
  });

  it("returns undefined when no date is derivable", () => {
    expect(solClock(undefined, undefined)).toBeUndefined();
  });
});

describe("flagKey", () => {
  it("groups reworded statute flags", () => {
    expect(flagKey("Statute of limitations approaching")).toBe(flagKey("deadline expiring soon"));
  });
  it("groups attorney-representation flags", () => {
    expect(flagKey("Caller already has an attorney")).toBe(flagKey("represented by another firm"));
  });
  it("falls back to a label prefix for unknown categories", () => {
    expect(flagKey("Something entirely novel happened here").length).toBeLessThanOrEqual(36);
  });
});

describe("computeCaseScore", () => {
  const mkChecklist = (coveredIds: string[]) =>
    [
      { id: "caller_identity", label: "Name & contact" },
      { id: "incident_type", label: "Incident type" },
      { id: "incident_date", label: "When" },
      { id: "location", label: "Where" },
      { id: "how_it_happened", label: "What happened" },
      { id: "injuries", label: "Injuries" },
      { id: "medical", label: "Medical care" },
      { id: "police_report", label: "Police report" },
      { id: "insurance", label: "Insurance" },
      { id: "representation", label: "Representation" },
      { id: "employment", label: "Employer" },
    ].map((f) => ({
      id: f.id,
      label: f.label,
      covered: coveredIds.includes(f.id),
      detail: coveredIds.includes(f.id) ? "detail" : undefined,
    })) as any[];

  it("scores a complete strong intake higher than an empty one", () => {
    const strong = computeCaseScore({
      checklist: mkChecklist([
        "caller_identity", "incident_type", "incident_date", "location",
        "how_it_happened", "injuries", "medical", "police_report", "insurance",
      ]),
      fields: {},
      flags: [],
    });
    const empty = computeCaseScore({ checklist: mkChecklist([]), fields: {}, flags: [] });
    expect(strong.value).toBeGreaterThan(empty.value);
    expect(strong.tier).not.toBe("low");
  });

  it("penalizes alert flags", () => {
    const base = computeCaseScore({
      checklist: mkChecklist(["injuries", "medical", "insurance"]),
      fields: {},
      flags: [],
    });
    const flagged = computeCaseScore({
      checklist: mkChecklist(["injuries", "medical", "insurance"]),
      fields: {},
      flags: [
        { label: "Medical emergency", severity: "alert" },
        { label: "Caller already represented", severity: "alert" },
      ],
    });
    expect(flagged.value).toBeLessThan(base.value);
  });

  it("rewards unrepresented callers and penalizes represented ones", () => {
    const checklist = mkChecklist(["representation"]);
    for (const item of checklist) {
      if (item.id === "representation") item.detail = "no attorney yet";
    }
    const unrep = computeCaseScore({ checklist, fields: {}, flags: [] });
    const checklist2 = mkChecklist(["representation"]);
    for (const item of checklist2) {
      if (item.id === "representation") item.detail = "already has an attorney";
    }
    const rep = computeCaseScore({ checklist: checklist2, fields: {}, flags: [] });
    expect(unrep.value).toBeGreaterThan(rep.value);
  });

  it("clamps to 0-100 and returns at most 4 drivers", () => {
    const score = computeCaseScore({
      checklist: mkChecklist([
        "caller_identity", "incident_type", "incident_date", "location",
        "how_it_happened", "injuries", "medical", "police_report", "insurance",
        "representation", "employment",
      ]),
      fields: {},
      flags: [],
    });
    expect(score.value).toBeGreaterThanOrEqual(0);
    expect(score.value).toBeLessThanOrEqual(100);
    expect(score.drivers.length).toBeLessThanOrEqual(4);
  });
});
