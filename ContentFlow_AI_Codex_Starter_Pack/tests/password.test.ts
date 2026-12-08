import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/password";

describe("password hashing", () => {
  it("stores an Argon2id hash and verifies only the matching password", async () => {
    const password = "local-test-password-2026";
    const hashedPassword = await hashPassword(password);

    expect(hashedPassword).toMatch(/^\$argon2id\$/);
    expect(hashedPassword).not.toContain(password);
    await expect(verifyPassword({ password, hash: hashedPassword })).resolves.toBe(true);
    await expect(verifyPassword({ password: "wrong-password", hash: hashedPassword })).resolves.toBe(false);
  });
});