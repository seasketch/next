import { piiRiskDetected, piiRiskPercent } from "./piiGeostatsDisplay";

describe("piiRiskPercent", () => {
  it("rounds floating-point scores to whole percentages without decimals", () => {
    expect(piiRiskPercent(0.482)).toBe(48);
    expect(piiRiskPercent(0.486)).toBe(49);
    expect(piiRiskPercent(0.155)).toBe(16);
    expect(piiRiskPercent(0.263)).toBe(26);
  });

  it("handles boundaries and undefined", () => {
    expect(piiRiskPercent(undefined)).toBe(0);
    expect(piiRiskPercent(0)).toBe(0);
    expect(piiRiskPercent(1)).toBe(100);
  });
});

describe("piiRiskDetected", () => {
  it("returns true only for positive scores", () => {
    expect(piiRiskDetected(undefined)).toBe(false);
    expect(piiRiskDetected(0)).toBe(false);
    expect(piiRiskDetected(0.482)).toBe(true);
  });
});
