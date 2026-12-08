import { describe, expect, it } from "vitest";
import { createEvidenceSourceContext, resolveAnalysisEvidence } from "@/lib/analysis-evidence";
import { normalizeText } from "@/lib/text-normalizer";
import { chunkText } from "@/lib/text-chunker";
import type { AnalysisEvidence } from "@/lib/analysis-schema";

function evidenceFor(sourceText: string, quote: string): AnalysisEvidence {
  const normalizedText = normalizeText(sourceText);
  const chunk = chunkText(normalizedText)[0];
  const start = normalizedText.indexOf(quote);
  return {
    chunkIndex: chunk.chunkIndex,
    quote,
    start,
    end: start + quote.length,
  };
}

describe("analysis evidence source mapping", () => {
  it("opens the exact original excerpt when normalized offsets map safely", () => {
    const source = "Opening sentence. Exact source quote. Closing sentence.";
    const evidence = evidenceFor(source, "Exact source quote.");
    const resolution = resolveAnalysisEvidence(evidence, createEvidenceSourceContext(source));

    expect(resolution).toEqual({
      verified: true,
      before: "Opening sentence. ",
      quote: "Exact source quote.",
      after: " Closing sentence.",
    });
  });

  it("validates chunk indexes and offsets before mapping evidence", () => {
    const source = "A source sentence. Another source sentence.";
    const evidence = evidenceFor(source, "A source sentence.");
    const context = createEvidenceSourceContext(source);

    expect(resolveAnalysisEvidence({ ...evidence, chunkIndex: 512 }, context).verified).toBe(false);
    expect(resolveAnalysisEvidence({ ...evidence, start: evidence.start + 1 }, context).verified).toBe(false);
  });

  it("does not claim an exact source highlight after text normalization changed the quote", () => {
    const source = "A   source sentence.\r\nAnother sentence.";
    const evidence = evidenceFor(source, "A source sentence.");
    const resolution = resolveAnalysisEvidence(evidence, createEvidenceSourceContext(source));

    expect(resolution).toEqual({ verified: false, quote: "A source sentence." });
  });

  it("maps UTF-16 offsets around astral characters without splitting them", () => {
    const source = "Intro 🚀. Exact source quote. Outro.";
    const evidence = evidenceFor(source, "Exact source quote.");
    const resolution = resolveAnalysisEvidence(evidence, createEvidenceSourceContext(source));

    expect(resolution.verified).toBe(true);
    if (resolution.verified) {
      expect(resolution.quote).toBe("Exact source quote.");
    }
  });
});
