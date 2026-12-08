import { expect, it, vi } from "vitest";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        streamTextContent: () => new ReadableStream({
          start(controller) {
            controller.enqueue({ items: [{ str: "x".repeat(1024 * 1024 + 1), hasEOL: false }] });
            controller.close();
          },
        }),
        cleanup: vi.fn(),
      }),
    }),
    destroy: async () => undefined,
  }),
}));

import { extractSourceText } from "@/lib/source-extraction";

it("stops PDF text streaming when the extracted-text limit is exceeded", async () => {
  await expect(extractSourceText("pdf", new Uint8Array()))
    .rejects.toMatchObject({ name: "MaterialProcessingError", status: 413 });
});
