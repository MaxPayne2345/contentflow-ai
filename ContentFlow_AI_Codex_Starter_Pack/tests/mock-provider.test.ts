import { describe, expect, it } from "vitest";
import { analysisResultSchema, ANALYSIS_SCHEMA_VERSION } from "@/lib/analysis-schema";
import type { ProviderAnalysisInput } from "@/lib/ai-provider";
import { mockProvider } from "@/lib/mock-provider";
import { PIPELINE_VERSION } from "@/lib/processing-versions";
import { chunkText } from "@/lib/text-chunker";

function makeInput(normalizedText: string): ProviderAnalysisInput {
  return {
    normalizedText,
    chunks: chunkText(normalizedText),
  };
}

describe("deterministic mock provider", () => {
  it("returns schema-valid extractive output and deterministic metadata", async () => {
    const input = makeInput("A product launch is planned.\n\nThe team will publish a guide.");
    const output = await mockProvider.analyze(input);
    const result = analysisResultSchema.safeParse({
      ...output,
      schemaVersion: ANALYSIS_SCHEMA_VERSION,
      pipelineVersion: PIPELINE_VERSION,
      provider: { key: mockProvider.metadata.key, model: mockProvider.metadata.model },
    });

    expect(mockProvider.metadata).toEqual({
      key: "mock",
      model: null,
      mode: "deterministic_mock",
      version: "1",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.topic.text).toBe("A product launch is planned.");
      expect(result.data.topic.evidence[0].quote).toBe("A product launch is planned.");
      expect(result.data.keyPoints.map((point) => point.text)).toContain(
        "The team will publish a guide.",
      );
    }
  });

  it("returns identical output for identical input", async () => {
    const input = makeInput("A short source sentence.");

    await expect(mockProvider.analyze(input)).resolves.toEqual(
      await mockProvider.analyze(input),
    );
  });

  it("leaves unsupported semantic fields empty and audience unknown", async () => {
    const output = await mockProvider.analyze(makeInput("The source mentions a meeting."));

    expect(output).toMatchObject({
      facts: [],
      arguments: [],
      conclusions: [],
      quotes: [],
      terms: [],
      audience: { description: null, basis: "unknown", evidence: [] },
    });
    expect(output.warnings).toHaveLength(1);
    expect(output.warnings[0].code).toBe("mock_provider");
  });
});
