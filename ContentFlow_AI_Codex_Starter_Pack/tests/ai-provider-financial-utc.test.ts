import { describe, it, expect } from "vitest";
import { computePeriods } from "@/lib/ai-provider-financial";

describe("computePeriods() UTC verification", () => {
  it("same date produces consistent daily and monthly", () => {
    const result = computePeriods("2026-03-15");
    expect(result.dailyStart).toBe("2026-03-15");
    expect(result.monthlyStart).toBe("2026-03-01");
  });

  it("month boundary: Jan 1 -> daily=Jan 1, monthly=Jan 1", () => {
    const result = computePeriods("2026-01-01");
    expect(result.dailyStart).toBe("2026-01-01");
    expect(result.monthlyStart).toBe("2026-01-01");
  });

  it("end of month: Jan 31 -> monthly=Jan 1", () => {
    const result = computePeriods("2026-01-31");
    expect(result.dailyStart).toBe("2026-01-31");
    expect(result.monthlyStart).toBe("2026-01-01");
  });

  it("year boundary: Dec 31 -> daily=Dec 31, monthly=Dec 1", () => {
    const result = computePeriods("2026-12-31");
    expect(result.dailyStart).toBe("2026-12-31");
    expect(result.monthlyStart).toBe("2026-12-01");
  });

  it("leap year Feb 29", () => {
    const result = computePeriods("2024-02-29");
    expect(result.dailyStart).toBe("2024-02-29");
    expect(result.monthlyStart).toBe("2024-02-01");
  });

  it("non-leap year Feb 28", () => {
    const result = computePeriods("2025-02-28");
    expect(result.dailyStart).toBe("2025-02-28");
    expect(result.monthlyStart).toBe("2025-02-01");
  });

  it("UTC midnight: 2026-06-15 produces same periods regardless of process timezone", () => {
    // computePeriods operates on the input string only, no Date object
    // So it is immune to process timezone differences
    const result = computePeriods("2026-06-15");
    expect(result.dailyStart).toBe("2026-06-15");
    expect(result.monthlyStart).toBe("2026-06-01");
  });

  it("rejects invalid date format", () => {
    expect(() => computePeriods("2026-1-15")).toThrow();
    expect(() => computePeriods("15-03-2026")).toThrow();
    expect(() => computePeriods("2026/03/15")).toThrow();
    expect(() => computePeriods("")).toThrow();
    expect(() => computePeriods("not-a-date")).toThrow();
  });

  it("single moment: daily and monthly derived from same input", () => {
    // The key invariant: both periods come from the same utcDate string
    // not from separate Date.now() calls
    const dateStr = "2026-03-15";
    const result = computePeriods(dateStr);
    // Both derived from the same string
    expect(result.dailyStart).toBe(dateStr);
    expect(result.monthlyStart).toBe(dateStr.slice(0, 8) + "01");
  });
});