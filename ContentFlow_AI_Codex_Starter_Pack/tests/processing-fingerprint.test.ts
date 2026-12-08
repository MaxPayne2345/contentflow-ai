import { describe, expect, it } from "vitest";
import { fingerprintNormalizedText } from "@/lib/processing-fingerprint";
import { normalizeText } from "@/lib/text-normalizer";

describe("normalized-text fingerprint", () => {
  it("uses lowercase SHA-256 hex of normalized UTF-8 text", () => {
    expect(fingerprintNormalizedText("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("is stable for equivalent normalized text and changes when text changes", () => {
    const first = normalizeText("A  \r\nB");
    const equivalent = normalizeText("A\nB");

    expect(first).toBe(equivalent);
    expect(fingerprintNormalizedText(first)).toBe(fingerprintNormalizedText(equivalent));
    expect(fingerprintNormalizedText(first)).not.toBe(fingerprintNormalizedText("A\nC"));
  });
});
