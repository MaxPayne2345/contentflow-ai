import { describe, expect, it } from "vitest";
import { projectCreateSchema, projectTitleSchema } from "@/lib/validation";

describe("project title validation", () => {
  it("trims whitespace and accepts a non-empty title", () => {
    expect(projectTitleSchema.parse("  Мой проект  ")).toBe("Мой проект");
  });

  it("rejects empty and oversized titles", () => {
    expect(projectTitleSchema.safeParse("   ").success).toBe(false);
    expect(projectTitleSchema.safeParse("x".repeat(121)).success).toBe(false);
  });

  it("rejects control characters in submitted project data", () => {
    expect(projectCreateSchema.safeParse({ title: "Проект\n1" }).success).toBe(false);
  });
});