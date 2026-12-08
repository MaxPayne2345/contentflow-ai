import { createHash } from "node:crypto";

/**
 * Returns lowercase SHA-256 hex of the UTF-8 bytes of already-normalized text,
 * without a prefix. The database stores this as exactly 64 hexadecimal chars.
 */
export function fingerprintNormalizedText(normalizedText: string): string {
  return createHash("sha256").update(normalizedText, "utf8").digest("hex");
}
