import {
  AIProviderError,
  type AIProvider,
  type ProviderAnalysisInput,
  type ProviderAnalysisOutput,
} from "@/lib/ai-provider";
import { MOCK_PROVIDER_VERSION, MAX_PROCESSING_CHUNKS } from "@/lib/processing-versions";

type ExtractedExcerpt = {
  text: string;
  chunkIndex: number;
  start: number;
  end: number;
  quote: string;
};

function truncateUtf16(text: string, maximumLength: number): string {
  let end = Math.min(text.length, maximumLength);
  const lastCodeUnit = text.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

function extractExcerpts(input: ProviderAnalysisInput): ExtractedExcerpt[] {
  const excerpts: ExtractedExcerpt[] = [];
  const seenOffsets = new Set<string>();
  const sentencePattern = /[^.!?…。！？]+[.!?…。！？]*/gu;

  for (const chunk of input.chunks) {
    for (const match of chunk.text.matchAll(sentencePattern)) {
      const segment = match[0];
      const leadingWhitespace = segment.length - segment.trimStart().length;
      const trimmedSegment = segment.trim();
      if (!trimmedSegment) {
        continue;
      }

      const start = chunk.startOffset + (match.index ?? 0) + leadingWhitespace;
      const quote = truncateUtf16(
        input.normalizedText.slice(start, start + trimmedSegment.length),
        1_000,
      );
      const end = start + quote.length;
      const offsetKey = `${start}:${end}`;
      if (!quote || seenOffsets.has(offsetKey)) {
        continue;
      }

      seenOffsets.add(offsetKey);
      excerpts.push({
        text: quote,
        chunkIndex: chunk.chunkIndex,
        start,
        end,
        quote,
      });
    }
  }

  return excerpts;
}

function makeOutput(input: ProviderAnalysisInput): ProviderAnalysisOutput {
  if (
    !input.normalizedText.trim() ||
    input.chunks.length === 0 ||
    input.chunks.length > MAX_PROCESSING_CHUNKS
  ) {
    throw new AIProviderError("invalid_input");
  }

  const excerpts = extractExcerpts(input);
  const firstExcerpt = excerpts[0];
  const fallbackQuote = truncateUtf16(input.normalizedText, 1_000);
  const topicExcerpt = firstExcerpt?.quote ?? fallbackQuote;
  const truncatedSummary = truncateUtf16(input.normalizedText, 4_000);
  const summary = truncatedSummary.trim()
    ? truncatedSummary
    : firstExcerpt?.quote ?? fallbackQuote;
  const topicEvidence = firstExcerpt
    ? {
        chunkIndex: firstExcerpt.chunkIndex,
        quote: firstExcerpt.quote,
        start: firstExcerpt.start,
        end: firstExcerpt.end,
      }
    : {
        chunkIndex: input.chunks[0].chunkIndex,
        quote: fallbackQuote,
        start: 0,
        end: fallbackQuote.length,
      };

  return {
    language: { code: null, confidence: null },
    topic: {
      text: truncateUtf16(topicExcerpt, 500),
      evidence: [topicEvidence],
    },
    summary,
    keyPoints: excerpts.slice(0, 10).map((excerpt) => ({
      text: excerpt.text,
      evidence: [{
        chunkIndex: excerpt.chunkIndex,
        quote: excerpt.quote,
        start: excerpt.start,
        end: excerpt.end,
      }],
    })),
    facts: [],
    arguments: [],
    conclusions: [],
    quotes: [],
    terms: [],
    audience: { description: null, basis: "unknown", evidence: [] },
    warnings: [{
      code: "mock_provider",
      message: "Deterministic mock extraction is not semantic analysis; unsupported claims are omitted.",
      evidence: [],
    }],
  };
}

export const mockProvider: AIProvider = Object.freeze({
  metadata: Object.freeze({
    key: "mock",
    model: null,
    mode: "deterministic_mock",
    version: MOCK_PROVIDER_VERSION,
  }),
  async analyze(input: ProviderAnalysisInput) {
    return makeOutput(input);
  },
});
