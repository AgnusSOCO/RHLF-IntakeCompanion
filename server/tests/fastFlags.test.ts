import { describe, it, expect } from "vitest";
import { scanFastFlags } from "../src/assist/fastFlags";

function categories(text: string): string[] {
  return scanFastFlags(text).map((h) => h.category);
}

describe("scanFastFlags — high-precision critical detection", () => {
  it("fires on already-represented in English and Spanish", () => {
    expect(categories("I already have an attorney handling this")).toContain("attorney");
    expect(categories("es que ya tengo abogado para el caso")).toContain("attorney");
  });

  it("fires on medical emergencies", () => {
    expect(categories("he's unconscious and bleeding badly")).toContain("medical-emergency");
    expect(categories("no puedo respirar bien")).toContain("medical-emergency");
  });

  it("fires on minors involved", () => {
    expect(categories("my 8 year old daughter was in the car with me")).toContain("minor");
    expect(categories("mi hijo estaba en el carro")).toContain("minor");
  });

  it("fires on do-not-contact requests", () => {
    expect(categories("please stop calling me about this")).toContain("do-not-contact");
    expect(categories("no me llame más")).toContain("do-not-contact");
  });

  it("fires on hit-and-run and uninsured as info", () => {
    const hr = scanFastFlags("the other driver took off, it was a hit and run");
    expect(hr.map((h) => h.category)).toContain("hit-and-run");
    expect(hr.find((h) => h.category === "hit-and-run")!.flag.severity).toBe("info");
    expect(categories("the other driver didn't have insurance")).toContain("insurance");
  });

  it("fires on recorded statements already given", () => {
    expect(categories("I already gave a recorded statement to the insurance adjuster")).toContain(
      "recorded-statement"
    );
  });

  it("does NOT fire on routine intake speech (precision guard)", () => {
    expect(scanFastFlags("my name is Maria Garcia")).toHaveLength(0);
    expect(scanFastFlags("it happened last Tuesday on Flamingo Road")).toHaveLength(0);
    expect(scanFastFlags("I went to the hospital the next day")).toHaveLength(0);
    expect(scanFastFlags("the light was green when I entered the intersection")).toHaveLength(0);
    // mentioning children in passing is not "minor involved"
    expect(scanFastFlags("I have two kids at home waiting for me")).toHaveLength(0);
  });

  it("ignores very short fragments", () => {
    expect(scanFastFlags("help")).toHaveLength(0);
    expect(scanFastFlags("")).toHaveLength(0);
  });
});
