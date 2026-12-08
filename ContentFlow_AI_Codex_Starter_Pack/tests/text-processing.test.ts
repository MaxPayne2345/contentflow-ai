import { describe, expect, it } from "vitest";
import { chunkText, DEFAULT_TEXT_CHUNK_OPTIONS } from "@/lib/text-chunker";
import { normalizeText } from "@/lib/text-normalizer";

function expectLosslessCoverage(
  source: string,
  chunks: ReturnType<typeof chunkText>,
  maxSize: number = DEFAULT_TEXT_CHUNK_OPTIONS.maxSize,
): void {
  if (!source) {
    expect(chunks).toEqual([]);
    return;
  }

  expect(chunks.length).toBeGreaterThan(0);
  expect(chunks[0].startOffset).toBe(0);
  expect(chunks[chunks.length - 1].endOffset).toBe(source.length);

  let reconstructed = chunks[0].text;
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    expect(chunk.chunkIndex).toBe(index);
    expect(chunk.text).not.toBe("");
    expect(chunk.text).toBe(source.slice(chunk.startOffset, chunk.endOffset));
    expect(Array.from(chunk.text).length).toBeLessThanOrEqual(maxSize);

    if (index === 0) {
      continue;
    }

    const previous = chunks[index - 1];
    expect(chunk.startOffset).toBeLessThanOrEqual(previous.endOffset);
    expect(chunk.startOffset).toBeGreaterThan(previous.startOffset);
    reconstructed += chunk.text.slice(previous.endOffset - chunk.startOffset);
  }

  expect(reconstructed).toBe(source);
}

describe("normalizeText", () => {
  it("returns an empty string for empty and whitespace-only input", () => {
    expect(normalizeText("")).toBe("");
    expect(normalizeText(" \t\r\n \n\n")).toBe("");
  });

  it("normalizes line endings, repeated whitespace, and blank lines deterministically", () => {
    const input = "\r\nFirst   line\twith spaces.\r\n\r\n\r\nSecond line.  \r";
    const expected = "First line with spaces.\n\nSecond line.";
    expect(normalizeText(input)).toBe(expected);
    expect(normalizeText(input)).toBe(normalizeText(input));
  });

  it("normalizes Unicode to NFC and removes NUL without removing content", () => {
    expect(normalizeText("Cafe\u0301 \u0000text 😀")).toBe("Café text 😀");
  });

  it("preserves headings, list markers, quotes, paragraph order, and indentation", () => {
    const input = [
      "##  Заголовок",
      "",
      "1.  Первый пункт",
      "   - вложенный пункт",
      "",
      "> Цитата автора.",
      "",
      "English paragraph.",
    ].join("\n");

    expect(normalizeText(input)).toBe([
      "## Заголовок",
      "",
      "1. Первый пункт",
      "   - вложенный пункт",
      "",
      "> Цитата автора.",
      "",
      "English paragraph.",
    ].join("\n"));
  });

  it("normalizes Russian and English text without translating or dropping words", () => {
    expect(normalizeText("Привет, мир! Hello, world!")).toBe("Привет, мир! Hello, world!");
  });
});

describe("chunkText", () => {
  it("returns no chunks for empty input and a single exact chunk for short input", () => {
    expect(chunkText("")).toEqual([]);
    const chunks = chunkText("Короткий текст. Short text.");
    expect(chunks).toEqual([{
      chunkIndex: 0,
      text: "Короткий текст. Short text.",
      startOffset: 0,
      endOffset: "Короткий текст. Short text.".length,
    }]);
  });

  it("uses the configured overlap and exact UTF-16 offsets for symbol fallback", () => {
    const source = "x".repeat(12_000);
    const chunks = chunkText(source);
    expect(chunks[0].endOffset - chunks[0].startOffset).toBe(4_000);
    expect(chunks[1].startOffset).toBe(3_700);
    expect(chunks[0].endOffset - chunks[1].startOffset).toBe(300);
    expectLosslessCoverage(source, chunks);
  });

  it("prefers paragraph and heading boundaries, then sentence boundaries", () => {
    const paragraphs = [
      "## Первый раздел\n" + "Первая мысль. ".repeat(140),
      "## Второй раздел\n" + "Second paragraph! ".repeat(140),
      "## Третий раздел\n" + "Последняя мысль? ".repeat(140),
    ].join("\n\n");
    const paragraphChunks = chunkText(paragraphs);
    expectLosslessCoverage(paragraphs, paragraphChunks);
    expect(paragraphChunks.some((chunk) => chunk.text.includes("## Второй раздел"))).toBe(true);

    const sentenceText = "Первая мысль. ".repeat(900);
    const sentenceChunks = chunkText(sentenceText);
    expectLosslessCoverage(sentenceText, sentenceChunks);
    expect(sentenceChunks[0].text.endsWith(".")).toBe(true);
  });

  it("falls back to bounded symbol chunks when text has no punctuation", () => {
    const source = "Русский English без знаков препинания ".repeat(400);
    const chunks = chunkText(source);
    expect(chunks.every((chunk) => Array.from(chunk.text).length <= 6_000)).toBe(true);
    expectLosslessCoverage(source, chunks);
  });

  it("does not split supplementary Unicode characters and maps offsets to normalized text", () => {
    const source = "😀界".repeat(5_000);
    const chunks = chunkText(source, { targetSize: 100, maxSize: 120, overlap: 10 });
    expectLosslessCoverage(source, chunks, 120);
    expect(chunks.every((chunk) => !/[\uD800-\uDBFF]$/u.test(chunk.text))).toBe(true);
    expect(chunks.every((chunk) => !/^[\uDC00-\uDFFF]/u.test(chunk.text))).toBe(true);
  });

  it("handles text around 1 MiB without loss or oversized chunks", () => {
    const source = "x".repeat(1024 * 1024);
    const chunks = chunkText(source);
    expect(chunks.length).toBeGreaterThan(200);
    expect(chunks.every((chunk) => Array.from(chunk.text).length <= DEFAULT_TEXT_CHUNK_OPTIONS.maxSize)).toBe(true);
    expectLosslessCoverage(source, chunks);
  });

  it("rejects invalid chunk options", () => {
    expect(() => chunkText("text", { targetSize: 0 })).toThrow(RangeError);
    expect(() => chunkText("text", { targetSize: 10, maxSize: 9 })).toThrow(RangeError);
    expect(() => chunkText("text", { targetSize: 10, overlap: 10 })).toThrow(RangeError);
  });
});
