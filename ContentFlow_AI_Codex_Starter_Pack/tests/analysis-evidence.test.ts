import { describe, expect, it } from "vitest";
import {
  createEvidenceSourceContext,
  resolveAnalysisEvidence,
} from "@/lib/analysis-evidence";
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

  it("returns unverified when the quote does not match the normalized source text", () => {
    const source = "The quick brown fox jumps over the lazy dog.";
    const context = createEvidenceSourceContext(source);
    const quote = "The quick brown cat jumps over the lazy dog.";

    const evidence = {
      chunkIndex: 0,
      quote,
      start: 0,
      end: quote.length,
    };

    const resolution = resolveAnalysisEvidence(evidence, context);
    expect(resolution.verified).toBe(false);
    if (!resolution.verified) {
      expect(resolution.quote).toBe(quote);
    }
  });

  it("returns unverified when the quote appears in normalized text but not in the raw source", () => {
    const source = "A   source   sentence.\nAnother sentence.";
    const normalizedText = source.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
    const quote = "A source sentence.";
    const start = normalizedText.indexOf(quote);

    const chunk = chunkText(normalizedText)[0];
    const evidence = {
      chunkIndex: chunk.chunkIndex,
      quote,
      start,
      end: start + quote.length,
    };

    const resolution = resolveAnalysisEvidence(evidence, createEvidenceSourceContext(source));
    expect(resolution.verified).toBe(false);
    if (!resolution.verified) {
      expect(resolution.quote).toBe(quote);
    }
  });

  it("returns unverified when chunkIndex points to a non-existent chunk", () => {
    const source = "Some text here.";
    const evidence: AnalysisEvidence = {
      chunkIndex: 999,
      quote: "Some",
      start: 0,
      end: 4,
    };

    const resolution = resolveAnalysisEvidence(evidence, createEvidenceSourceContext(source));
    expect(resolution.verified).toBe(false);
  });

  it("returns unverified when offsets extend beyond the chunk boundary", () => {
    const source = "First sentence. Second sentence.";
    const context = createEvidenceSourceContext(source);
    const quote = "First sentence.";
    const start = context.normalizedText.indexOf(quote);

    const chunk = context.chunks[0];
    const evidence: AnalysisEvidence = {
      chunkIndex: 0,
      quote,
      start,
      end: chunk.endOffset + 100,
    };

    const resolution = resolveAnalysisEvidence(evidence, context);
    expect(resolution.verified).toBe(false);
  });

  it("returns unverified when the quote extracted from normalized text does not match the raw source", () => {
    const source = "Text with\ttabs and\r\nline breaks.";
    const normalizedText = normalizeText(source);
    const quote = "Text with tabs and line breaks.";
    const start = normalizedText.indexOf(quote);

    const chunk = chunkText(normalizedText)[0];
    const evidence: AnalysisEvidence = {
      chunkIndex: chunk.chunkIndex,
      quote,
      start,
      end: start + quote.length,
    };

    const resolution = resolveAnalysisEvidence(evidence, createEvidenceSourceContext(source));
    expect(resolution.verified).toBe(false);
  });
});
