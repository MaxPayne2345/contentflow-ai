export const DEFAULT_TEXT_CHUNK_OPTIONS = Object.freeze({
  targetSize: 4_000,
  maxSize: 6_000,
  overlap: 300,
});

export type TextChunkOptions = {
  targetSize?: number;
  maxSize?: number;
  overlap?: number;
};

export type TextChunk = {
  chunkIndex: number;
  text: string;
  startOffset: number;
  endOffset: number;
};

function codePointOffsets(text: string): Uint32Array {
  const offsets = new Uint32Array(text.length + 1);
  let codePointIndex = 0;
  let offset = 0;

  offsets[codePointIndex] = offset;
  while (offset < text.length) {
    const codePoint = text.codePointAt(offset);
    offset += codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
    offsets[++codePointIndex] = offset;
  }

  return offsets.subarray(0, codePointIndex + 1);
}

function codePointAt(text: string, offsets: Uint32Array, index: number): number {
  return text.codePointAt(offsets[index]) ?? 0;
}

function isWhitespace(codePoint: number): boolean {
  return /\s/u.test(String.fromCodePoint(codePoint));
}

function findStructuralBoundaries(text: string, offsets: Uint32Array): number[] {
  const boundaries: number[] = [];
  const pointCount = offsets.length - 1;
  let lineStart = 0;

  for (let index = 0; index <= pointCount; index += 1) {
    if (index !== pointCount && codePointAt(text, offsets, index) !== 0x0a) {
      continue;
    }

    const line = text.slice(offsets[lineStart], offsets[index]);
    if (lineStart > 0 && /^\s{0,3}#{1,6}(?:\s|$)/u.test(line)) {
      boundaries.push(lineStart);
    }

    if (index < pointCount && codePointAt(text, offsets, index + 1) === 0x0a) {
      boundaries.push(index + 2);
    }

    lineStart = index + 1;
  }

  return [...new Set(boundaries)].sort((left, right) => left - right);
}

function findSentenceBoundaries(text: string, offsets: Uint32Array): number[] {
  const boundaries: number[] = [];
  const pointCount = offsets.length - 1;
  const punctuation = new Set([0x2e, 0x21, 0x3f, 0x2026, 0x3002, 0xff01, 0xff1f]);
  const closingMarks = new Set([
    0x22, 0x27, 0x29, 0x5d, 0x7d, 0xbb, 0x2019, 0x201d, 0x3009, 0x300b, 0x3011,
  ]);

  for (let index = 0; index < pointCount; index += 1) {
    const current = codePointAt(text, offsets, index);
    if (!punctuation.has(current)) {
      continue;
    }

    if (
      current === 0x2e &&
      index > 0 &&
      index + 1 < pointCount &&
      /\d/u.test(String.fromCodePoint(codePointAt(text, offsets, index - 1))) &&
      /\d/u.test(String.fromCodePoint(codePointAt(text, offsets, index + 1)))
    ) {
      continue;
    }

    let end = index + 1;
    while (end < pointCount && punctuation.has(codePointAt(text, offsets, end))) {
      end += 1;
    }
    while (end < pointCount && closingMarks.has(codePointAt(text, offsets, end))) {
      end += 1;
    }

    if (end === pointCount || isWhitespace(codePointAt(text, offsets, end))) {
      boundaries.push(end);
      index = end - 1;
    }
  }

  return boundaries;
}

function selectBoundary(
  boundaries: number[],
  start: number,
  minimumEnd: number,
  targetEnd: number,
  maximumEnd: number,
): number | undefined {
  let lastBeforeTarget: number | undefined;
  let low = 0;
  let high = boundaries.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle] <= start) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  for (let index = low; index < boundaries.length; index += 1) {
    const boundary = boundaries[index];
    if (boundary < minimumEnd) {
      continue;
    }
    if (boundary <= targetEnd) {
      lastBeforeTarget = boundary;
      continue;
    }
    if (boundary <= maximumEnd) {
      return lastBeforeTarget ?? boundary;
    }
    break;
  }

  return lastBeforeTarget;
}

function validateOptions(options: TextChunkOptions): Required<TextChunkOptions> {
  const resolved = { ...DEFAULT_TEXT_CHUNK_OPTIONS, ...options };
  if (
    !Number.isInteger(resolved.targetSize) ||
    !Number.isInteger(resolved.maxSize) ||
    !Number.isInteger(resolved.overlap) ||
    resolved.targetSize < 1 ||
    resolved.maxSize < resolved.targetSize ||
    resolved.overlap < 0 ||
    resolved.overlap >= resolved.targetSize
  ) {
    throw new RangeError("Chunk sizes must be positive integers, with overlap smaller than targetSize.");
  }

  return resolved;
}

/**
 * Splits normalized text by Unicode code points. Offsets are UTF-16 indexes
 * compatible with String.slice and always point to code-point boundaries.
 */
export function chunkText(text: string, options: TextChunkOptions = {}): TextChunk[] {
  if (text.length === 0) {
    return [];
  }

  const { targetSize, maxSize, overlap } = validateOptions(options);
  const offsets = codePointOffsets(text);
  const pointCount = offsets.length - 1;
  const structuralBoundaries = findStructuralBoundaries(text, offsets);
  const sentenceBoundaries = findSentenceBoundaries(text, offsets);
  const chunks: TextChunk[] = [];
  let start = 0;

  while (start < pointCount) {
    const remaining = pointCount - start;
    let end = pointCount;

    if (remaining > maxSize) {
      const targetEnd = start + targetSize;
      const maximumEnd = start + maxSize;
      const minimumEnd = start + Math.ceil(targetSize / 2);
      end =
        selectBoundary(structuralBoundaries, start, minimumEnd, targetEnd, maximumEnd) ??
        selectBoundary(sentenceBoundaries, start, minimumEnd, targetEnd, maximumEnd) ??
        targetEnd;
    }

    const startOffset = offsets[start];
    const endOffset = offsets[end];
    chunks.push({
      chunkIndex: chunks.length,
      text: text.slice(startOffset, endOffset),
      startOffset,
      endOffset,
    });

    if (end === pointCount) {
      break;
    }

    const nextStart = end - overlap;
    if (nextStart <= start) {
      throw new Error("Chunker failed to advance.");
    }
    start = nextStart;
  }

  return chunks;
}
