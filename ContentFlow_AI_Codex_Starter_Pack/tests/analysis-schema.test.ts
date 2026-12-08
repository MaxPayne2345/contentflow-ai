import { describe, expect, it } from "vitest";
import { analysisResultSchema, ANALYSIS_SCHEMA_VERSION } from "@/lib/analysis-schema";

const validAnalysis = {
  schemaVersion: ANALYSIS_SCHEMA_VERSION,
  pipelineVersion: "1",
  provider: { key: "mock", model: null },
  language: { code: "ru", confidence: 0.9 },
  topic: { text: "Тема", evidence: [{ chunkIndex: 0, quote: "Тема источника", start: 0, end: 14 }] },
  summary: "Краткое содержание.",
  keyPoints: [{ text: "Тезис.", evidence: [] }],
  facts: [{
    claim: "Утверждение из источника.",
    evidence: [{ chunkIndex: 0, quote: "Текст утверждения", start: 15, end: 32 }],
    verification: "not_independently_verified",
  }],
  arguments: [{ claim: "Аргумент.", premises: ["Посылка."], evidence: [] }],
  conclusions: [{ text: "Вывод.", evidence: [] }],
  quotes: [{ text: "Цитата.", evidence: { chunkIndex: 0, quote: "Цитата.", start: 33, end: 40 } }],
  terms: [{ term: "Термин", definition: null, evidence: [] }],
  audience: { description: null, basis: "unknown", evidence: [] },
  warnings: [{ code: "unverified_claim", message: "Сведения не проверялись независимо.", evidence: [] }],
};

describe("analysisResultSchema", () => {
  it("accepts a complete versioned analysis and preserves source-claim semantics", () => {
    const result = analysisResultSchema.parse(validAnalysis);
    expect(result.schemaVersion).toBe("1.0");
    expect(result.facts[0].verification).toBe("not_independently_verified");
  });

  it("rejects missing sections, invalid evidence offsets, and unknown fields", () => {
    const missingTopic = { ...validAnalysis, topic: undefined };
    expect(analysisResultSchema.safeParse(missingTopic).success).toBe(false);

    const invalidEvidence = {
      ...validAnalysis,
      topic: { text: "Тема", evidence: [{ chunkIndex: 0, quote: "q", start: 10, end: 10 }] },
    };
    expect(analysisResultSchema.safeParse(invalidEvidence).success).toBe(false);

    expect(analysisResultSchema.safeParse({ ...validAnalysis, unrecognized: true }).success).toBe(false);
  });

  it("rejects unverified-fact relabeling, oversized strings, and oversized arrays", () => {
    const claimedVerified = {
      ...validAnalysis,
      facts: [{ ...validAnalysis.facts[0], verification: "verified" }],
    };
    expect(analysisResultSchema.safeParse(claimedVerified).success).toBe(false);

    const longSummary = { ...validAnalysis, summary: "x".repeat(4_001) };
    expect(analysisResultSchema.safeParse(longSummary).success).toBe(false);

    const tooManyWarnings = {
      ...validAnalysis,
      warnings: Array.from({ length: 51 }, (_, index) => ({
        code: `warning_${index}`,
        message: "Предупреждение.",
        evidence: [],
      })),
    };
    expect(analysisResultSchema.safeParse(tooManyWarnings).success).toBe(false);
  });

  it("rejects inconsistent unknown-audience claims", () => {
    const inconsistentAudience = {
      ...validAnalysis,
      audience: { description: "Все пользователи", basis: "unknown", evidence: [] },
    };
    expect(analysisResultSchema.safeParse(inconsistentAudience).success).toBe(false);
  });
});
