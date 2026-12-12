import { describe, it, expect } from "vitest";
import { computePeriods, validateDecimalString } from "@/lib/ai-provider-financial";
import { AiProviderFinancialError } from "@/lib/ai-provider-financial";

describe("computePeriods", () => {
  it("computes daily period as the input date", () => {
    const result = computePeriods("2026-03-15");
    expect(result.dailyStart).toBe("2026-03-15");
  });

  it("computes monthly period as the first of the month", () => {
    const result = computePeriods("2026-03-15");
    expect(result.monthlyStart).toBe("2026-03-01");
  });

  it("handles month boundaries correctly", () => {
    const result = computePeriods("2026-01-01");
    expect(result.dailyStart).toBe("2026-01-01");
    expect(result.monthlyStart).toBe("2026-01-01");
  });

  it("handles end of month", () => {
    const result = computePeriods("2026-02-28");
    expect(result.dailyStart).toBe("2026-02-28");
    expect(result.monthlyStart).toBe("2026-02-01");
  });

  it("handles leap year", () => {
    const result = computePeriods("2024-02-29");
    expect(result.dailyStart).toBe("2024-02-29");
    expect(result.monthlyStart).toBe("2024-02-01");
  });
});

describe("validateDecimalString", () => {
  it("accepts valid positive decimal with 4 decimal places", () => {
    expect(validateDecimalString("12345678.1234")).toBe("12345678.1234");
  });

  it("accepts valid integer", () => {
    expect(validateDecimalString("99999999")).toBe("99999999");
  });

  it("accepts valid decimal with fewer places", () => {
    expect(validateDecimalString("10.5")).toBe("10.5");
    expect(validateDecimalString("10.50")).toBe("10.50");
    expect(validateDecimalString("10.500")).toBe("10.500");
  });

  it("rejects exponential notation", () => {
    expect(() => validateDecimalString("1e5")).toThrow(AiProviderFinancialError);
    expect(() => validateDecimalString("1E5")).toThrow(AiProviderFinancialError);
    expect(() => validateDecimalString("1.5e2")).toThrow(AiProviderFinancialError);
  });

  it("rejects more than 4 decimal places", () => {
    expect(() => validateDecimalString("10.12345")).toThrow(AiProviderFinancialError);
    expect(() => validateDecimalString("10.123456")).toThrow(AiProviderFinancialError);
  });

  it("rejects negative values", () => {
    expect(() => validateDecimalString("-5.0000")).toThrow(AiProviderFinancialError);
  });

  it("rejects empty string", () => {
    expect(() => validateDecimalString("")).toThrow(AiProviderFinancialError);
  });

  it("rejects whitespace-only string", () => {
    expect(() => validateDecimalString("   ")).toThrow(AiProviderFinancialError);
  });

  it("rejects non-numeric characters", () => {
    expect(() => validateDecimalString("abc")).toThrow(AiProviderFinancialError);
    expect(() => validateDecimalString("10abc")).toThrow(AiProviderFinancialError);
  });

  it("rejects null", () => {
    expect(() => validateDecimalString(null as unknown as string)).toThrow(AiProviderFinancialError);
  });

  it("rejects undefined", () => {
    expect(() => validateDecimalString(undefined as unknown as string)).toThrow(AiProviderFinancialError);
  });

  it("rejects max digits exceeded (9 integer digits)", () => {
    expect(() => validateDecimalString("123456789.1234")).toThrow(AiProviderFinancialError);
  });

  // --- Boundary tests for numeric(12,4) compliance ---

  it("accepts maximum allowed value 99999999.9999", () => {
    expect(validateDecimalString("99999999.9999")).toBe("99999999.9999");
  });

  it("rejects value exceeding numeric(12,4) integer part: 100000000", () => {
    expect(() => validateDecimalString("100000000")).toThrow(AiProviderFinancialError);
  });

  it("rejects zero", () => {
    expect(() => validateDecimalString("0")).toThrow(AiProviderFinancialError);
    expect(() => validateDecimalString("0.0")).toThrow(AiProviderFinancialError);
    expect(() => validateDecimalString("0.0000")).toThrow(AiProviderFinancialError);
  });

  it("accepts smallest valid positive value 0.0001", () => {
    expect(validateDecimalString("0.0001")).toBe("0.0001");
  });

  it("rejects 0.00001 (5 decimal places exceeds numeric(12,4))", () => {
    expect(() => validateDecimalString("0.00001")).toThrow(AiProviderFinancialError);
  });

  it("rejects exponential notation 1e4", () => {
    expect(() => validateDecimalString("1e4")).toThrow(AiProviderFinancialError);
  });

  it("rejects 1.23456 (5 decimal places)", () => {
    expect(() => validateDecimalString("1.23456")).toThrow(AiProviderFinancialError);
  });

  it("rejects negative number", () => {
    expect(() => validateDecimalString("-5.0")).toThrow(AiProviderFinancialError);
  });

  it("rejects string with leading spaces", () => {
    expect(() => validateDecimalString(" 10.5")).toThrow(AiProviderFinancialError);
  });

  it("rejects string with trailing spaces", () => {
    expect(() => validateDecimalString("10.5 ")).toThrow(AiProviderFinancialError);
  });

  it("rejects string with internal spaces", () => {
    expect(() => validateDecimalString("10 .5")).toThrow(AiProviderFinancialError);
  });

  it("rejects decimal point without digits after", () => {
    expect(() => validateDecimalString("10.")).toThrow(AiProviderFinancialError);
  });

  it("rejects decimal point without digits before", () => {
    expect(() => validateDecimalString(".5")).toThrow(AiProviderFinancialError);
  });

  it("rejects multiple decimal points", () => {
    expect(() => validateDecimalString("1.2.3")).toThrow(AiProviderFinancialError);
  });

  it("rejects scientific notation with uppercase E", () => {
    expect(() => validateDecimalString("1E5")).toThrow(AiProviderFinancialError);
  });

  it("rejects mixed exponential and decimal 1.5e2", () => {
    expect(() => validateDecimalString("1.5e2")).toThrow(AiProviderFinancialError);
  });
});
