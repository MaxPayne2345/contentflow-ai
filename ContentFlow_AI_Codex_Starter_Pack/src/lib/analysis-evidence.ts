import type { AnalysisEvidence } from "@/lib/analysis-schema";
import { chunkText, type TextChunk } from "@/lib/text-chunker";
import { normalizeText } from "@/lib/text-normalizer";

export type EvidenceSourceContext = {
  sourceText: string;
  normalizedText: string;
  chunks: TextChunk[];
};

export type EvidenceResolution =
  | { verified: true; before: string; quote: string; after: string }
  | { verified: false; quote: string };

const EVIDENCE_HASH_PREFIX = "#evidence=";

export function analysisEvidenceHash(evidence: AnalysisEvidence): string {
  return `${EVIDENCE_HASH_PREFIX}${encodeURIComponent(JSON.stringify({
    chunkIndex: evidence.chunkIndex,
    start: evidence.start,
    end: evidence.end,
    quote: evidence.quote,
  }))}`;
}

export function analysisEvidenceHref(materialId: string, evidence: AnalysisEvidence): string {
  return `/materials/${encodeURIComponent(materialId)}${analysisEvidenceHash(evidence)}`;
}

function parseEvidencePayload(payload: string): unknown {
  try {
    return JSON.parse(payload);
  } catch {
    return JSON.parse(decodeURIComponent(payload));
  }
}

export function parseAnalysisEvidenceHash(hash: string): AnalysisEvidence | undefined {
  if (!hash.startsWith(EVIDENCE_HASH_PREFIX)) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = parseEvidencePayload(hash.slice(EVIDENCE_HASH_PREFIX.length));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }

  const record = parsed as Record<string, unknown>;
  if (
    !Number.isSafeInteger(record.chunkIndex) ||
    !Number.isSafeInteger(record.start) ||
    !Number.isSafeInteger(record.end) ||
    typeof record.quote !== "string" ||
    record.quote.trim().length === 0
  ) {
    return undefined;
  }

  return {
    chunkIndex: record.chunkIndex as number,
    start: record.start as number,
    end: record.end as number,
    quote: record.quote,
  };
}

export function createEvidenceSourceContext(sourceText: string): EvidenceSourceContext {
  const normalizedText = normalizeText(sourceText);
  return {
    sourceText,
    normalizedText,
    chunks: chunkText(normalizedText),
  };
}

function chooseMarker(sourceText: string, reserved: string[]): string | undefined {
  for (const codePoint of [0xfdd0, 0xfdd1, 0xfdd2, 0xfdd3]) {
    const marker = String.fromCodePoint(codePoint);
    if (!sourceText.includes(marker) && !reserved.includes(marker)) {
      return marker;
    }
  }
  return undefined;
}

function safeExcerptBoundary(text: string, offset: number, direction: "start" | "end"): number {
  if (direction === "start" && offset > 0) {
    const current = text.charCodeAt(offset);
    const previous = text.charCodeAt(offset - 1);
    if (current >= 0xdc00 && current <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) {
      return offset - 1;
    }
  }
  if (direction === "end" && offset < text.length) {
    const previous = text.charCodeAt(offset - 1);
    const current = text.charCodeAt(offset);
    if (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff) {
      return offset + 1;
    }
  }
  return offset;
}

function exactSourceRange(
  context: EvidenceSourceContext,
  evidence: AnalysisEvidence,
  startMarker: string,
  endMarker: string,
): number | undefined {
  let candidate = context.sourceText.indexOf(evidence.quote);
  let candidatesChecked = 0;
  while (candidate !== -1 && candidatesChecked < 16) {
    const rawEnd = candidate + evidence.quote.length;
    const markedSource =
      context.sourceText.slice(0, candidate) +
      startMarker +
      context.sourceText.slice(candidate, rawEnd) +
      endMarker +
      context.sourceText.slice(rawEnd);
    const markedNormalized = normalizeText(markedSource);
    const normalizedStart = markedNormalized.indexOf(startMarker);
    const normalizedEnd = markedNormalized.indexOf(endMarker);
    if (
      normalizedStart === evidence.start &&
      normalizedEnd - startMarker.length === evidence.end
    ) {
      return candidate;
    }

    candidatesChecked += 1;
    candidate = context.sourceText.indexOf(evidence.quote, candidate + 1);
  }
  return undefined;
}

export function resolveAnalysisEvidence(
  evidence: AnalysisEvidence,
  context: EvidenceSourceContext,
): EvidenceResolution {
  const unsupported = (): EvidenceResolution => ({
    verified: false,
    quote: evidence.quote,
  });
  if (
    !Number.isSafeInteger(evidence.chunkIndex) ||
    !Number.isSafeInteger(evidence.start) ||
    !Number.isSafeInteger(evidence.end) ||
    evidence.start < 0 ||
    evidence.end <= evidence.start ||
    evidence.end > context.normalizedText.length
  ) {
    return unsupported();
  }

  const chunk = context.chunks[evidence.chunkIndex];
  if (
    !chunk ||
    evidence.start < chunk.startOffset ||
    evidence.end > chunk.endOffset ||
    context.normalizedText.slice(evidence.start, evidence.end) !== evidence.quote
  ) {
    return unsupported();
  }

  const startMarker = chooseMarker(context.sourceText, []);
  const endMarker = startMarker
    ? chooseMarker(context.sourceText, [startMarker])
    : undefined;
  if (!startMarker || !endMarker) {
    return unsupported();
  }

  const sourceStart = exactSourceRange(context, evidence, startMarker, endMarker);
  if (sourceStart === undefined) {
    return unsupported();
  }

  const sourceEnd = sourceStart + evidence.quote.length;
  const excerptStart = safeExcerptBoundary(
    context.sourceText,
    Math.max(0, sourceStart - 120),
    "start",
  );
  const excerptEnd = safeExcerptBoundary(
    context.sourceText,
    Math.min(context.sourceText.length, sourceEnd + 120),
    "end",
  );

  return {
    verified: true,
    before: context.sourceText.slice(excerptStart, sourceStart),
    quote: context.sourceText.slice(sourceStart, sourceEnd),
    after: context.sourceText.slice(sourceEnd, excerptEnd),
  };
}
