import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import postgres, { type Sql } from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, inArray } from "drizzle-orm";
import JSZip from "jszip";
import * as schema from "@/db/schema";
import { createAuth } from "@/lib/auth-config";
import {
  handleMaterialById,
  handleMaterialDownload,
  handleProjectMaterials,
} from "@/lib/materials-api";
import { LocalStorageAdapter } from "@/lib/source-storage";
import type { Database } from "@/db/client";

const appUrl = process.env.APP_URL ?? "http://localhost:3000";
const testRateLimitIp = `198.51.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;
const testEmails: string[] = [];
let sqlClient: Sql | undefined;
let database: Database;
let testAuth: ReturnType<typeof createAuth>;
let storageRoot: string;
let storage: LocalStorageAdapter;
let userA: { id: string; cookie: string; projectId: string };
let userB: { id: string; cookie: string; projectId: string };

function makeRequest(
  pathName: string,
  options: { method?: string; body?: string | FormData; cookie?: string } = {},
): Request {
  const headers = new Headers({ Origin: appUrl, "x-forwarded-for": testRateLimitIp });
  if (typeof options.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  if (options.cookie) {
    headers.set("Cookie", options.cookie);
  }

  return new Request(new URL(pathName, appUrl), {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  });
}

function cookiesFrom(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  return setCookies
    .map((cookie) => cookie.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

async function createUser(label: string): Promise<{ id: string; cookie: string; projectId: string }> {
  const suffix = crypto.randomUUID();
  const email = `materials-${label}-${suffix}@example.com`;
  const password = `Materials-${suffix}-A1!`;
  testEmails.push(email);

  const signUp = await testAuth.handler(makeRequest("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ name: `Materials ${label}`, email, password }),
  }));
  expect(signUp.status).toBe(200);

  const signIn = await testAuth.handler(makeRequest("/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email, password, rememberMe: true }),
  }));
  expect(signIn.status).toBe(200);

  const [user] = await database
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  const [workspace] = await database
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.userId, user.id))
    .limit(1);
  const [project] = await database
    .insert(schema.projects)
    .values({ workspaceId: workspace.id, title: `Materials test ${label}` })
    .returning({ id: schema.projects.id });

  return { id: user.id, cookie: cookiesFrom(signIn), projectId: project.id };
}

function uploadRequest(
  projectId: string,
  cookie: string,
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
  title?: string,
): Request {
  const form = new FormData();
  form.set("file", new File([Uint8Array.from(bytes)], filename, { type: mimeType }));
  if (title) {
    form.set("title", title);
  }
  return makeRequest(`/api/projects/${projectId}/materials`, {
    method: "POST",
    cookie,
    body: form,
  });
}

async function uploadText(projectId: string, cookie: string, title: string, text: string): Promise<Response> {
  return handleProjectMaterials(
    makeRequest(`/api/projects/${projectId}/materials`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ title, text }),
    }),
    projectId,
    testAuth,
    database,
    storage,
  );
}

async function makeDocx(text: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

function makePdf(text: string, pageCount = 1): Buffer {
  const textOperations = Array.from({ length: Math.ceil(text.length / 8_000) }, (_, index) => {
    const chunk = text.slice(index * 8_000, (index + 1) * 8_000).replace(/([\\()])/g, "\\$1");
    return `(${chunk}) Tj 0 -14 Td`;
  }).join("\n");
  const content = text ? `BT /F1 12 Tf 72 720 Td ${textOperations} ET` : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 4} 0 R`).join(" ")}] /Count ${pageCount} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...Array.from({ length: pageCount }, (_, index) => {
      const contentId = pageCount + index + 4;
      return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    }),
    ...Array.from({ length: pageCount }, () =>
      `<< /Length ${Buffer.byteLength(content, "utf8")} >>\nstream\n${content}\nendstream`,
    ),
  ].map((object, index) => `${index + 1} 0 obj\n${object}\nendobj\n`);

  let document = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(document, "utf8"));
    document += object;
  }
  const xrefOffset = Buffer.byteLength(document, "utf8");
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    document += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(document, "utf8");
}

beforeAll(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for materials integration tests.");
  }

  sqlClient = postgres(databaseUrl, { max: 2, connect_timeout: 10 });
  database = drizzle({ client: sqlClient, schema });
  testAuth = createAuth(database);
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "contentflow-materials-"));
  storage = new LocalStorageAdapter(storageRoot);
  userA = await createUser("one");
  userB = await createUser("two");
}, 60_000);

afterEach(async () => {
  if (!database || !storage || !userA || !userB) {
    return;
  }

  const projectIds = [userA.projectId, userB.projectId];
  const materials = await database
    .select({ storageKey: schema.sourceMaterials.storageKey })
    .from(schema.sourceMaterials)
    .where(inArray(schema.sourceMaterials.projectId, projectIds));
  for (const material of materials) {
    if (material.storageKey) {
      await storage.delete(material.storageKey);
    }
  }
  await database
    .delete(schema.sourceMaterials)
    .where(inArray(schema.sourceMaterials.projectId, projectIds));
});

afterAll(async () => {
  if (database && testEmails.length) {
    const users = await database
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(inArray(schema.users.email, testEmails));
    const userIds = users.map((user) => user.id);
    if (userIds.length) {
      await database.delete(schema.workspaces).where(inArray(schema.workspaces.userId, userIds));
      await database.delete(schema.users).where(inArray(schema.users.id, userIds));
    }
  }
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true });
  }
  await sqlClient?.end();
});

describe("Source materials PostgreSQL integration", () => {
  it("includes only the latest analysis status in the project material list", async () => {
    const uploaded = await uploadText(
      userA.projectId,
      userA.cookie,
      "Analysis status test",
      "Material text for the project list.",
    );
    const material = (await uploaded.json()).material;
    const olderCreatedAt = new Date("2025-01-01T00:00:00.000Z");
    const newerCreatedAt = new Date("2025-01-02T00:00:00.000Z");

    await database.insert(schema.materialProcessingJobs).values([
      {
        materialId: material.id,
        status: "failed",
        contentSha256: "a".repeat(64),
        pipelineVersion: "pipeline-test",
        normalizerVersion: "normalizer-test",
        chunkerVersion: "chunker-test",
        providerKey: "mock",
        providerVersion: "mock-test",
        createdAt: olderCreatedAt,
      },
      {
        materialId: material.id,
        status: "succeeded",
        contentSha256: "b".repeat(64),
        pipelineVersion: "pipeline-test",
        normalizerVersion: "normalizer-test",
        chunkerVersion: "chunker-test",
        providerKey: "mock",
        providerVersion: "mock-test",
        createdAt: newerCreatedAt,
      },
    ]);

    const listed = await handleProjectMaterials(
      makeRequest(`/api/projects/${userA.projectId}/materials`, { cookie: userA.cookie }),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(listed.status).toBe(200);
    const listedMaterial = (await listed.json()).materials.find(
      (row: { id: string }) => row.id === material.id,
    );
    expect(listedMaterial.processingStatus).toBe("succeeded");
    expect(listedMaterial).not.toHaveProperty("extractedText");
    expect(listedMaterial).not.toHaveProperty("storageKey");
  });

  it("extracts inserted text, TXT, DOCX and PDF and deletes private files", async () => {
    const unauthenticated = await handleProjectMaterials(
      makeRequest(`/api/projects/${userA.projectId}/materials`),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(unauthenticated.status).toBe(401);

    const textResponse = await uploadText(
      userA.projectId,
      userA.cookie,
      "Meeting notes",
      "First paragraph.\nSecond paragraph.",
    );
    expect(textResponse.status).toBe(201);
    const textMaterial = (await textResponse.json()).material;
    expect(textMaterial).toMatchObject({
      sourceType: "text",
      status: "ready",
      extractedText: "First paragraph.\nSecond paragraph.",
    });
    expect(textMaterial).not.toHaveProperty("storageKey");

    const txtResponse = await handleProjectMaterials(
      uploadRequest(
        userA.projectId,
        userA.cookie,
        "../notes.txt",
        new TextEncoder().encode("Text file content."),
        "text/plain",
      ),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(txtResponse.status).toBe(201);
    const txtMaterial = (await txtResponse.json()).material;
    expect(txtMaterial).toMatchObject({
      sourceType: "txt",
      status: "ready",
      originalFilename: "notes.txt",
      extractedText: "Text file content.",
    });
    expect(txtMaterial).not.toHaveProperty("storageKey");
    const [storedTxt] = await database
      .select({ storageKey: schema.sourceMaterials.storageKey })
      .from(schema.sourceMaterials)
      .where(eq(schema.sourceMaterials.id, txtMaterial.id))
      .limit(1);
    expect(storedTxt.storageKey).toMatch(/^[0-9a-f-]{36}$/i);

    const download = await handleMaterialDownload(
      makeRequest(`/api/materials/${txtMaterial.id}/download`, { cookie: userA.cookie }),
      txtMaterial.id,
      testAuth,
      database,
      storage,
    );
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("Text file content.");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");

    const docxResponse = await handleProjectMaterials(
      uploadRequest(
        userA.projectId,
        userA.cookie,
        "brief.docx",
        await makeDocx("DOCX paragraph."),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(docxResponse.status).toBe(201);
    expect((await docxResponse.json()).material).toMatchObject({
      sourceType: "docx",
      status: "ready",
      extractedText: "DOCX paragraph.",
    });

    const pdfResponse = await handleProjectMaterials(
      uploadRequest(userA.projectId, userA.cookie, "brief.pdf", makePdf("PDF paragraph."), "application/pdf"),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(pdfResponse.status).toBe(201);
    const pdfMaterial = (await pdfResponse.json()).material;
    expect(pdfMaterial).toMatchObject({
      sourceType: "pdf",
      status: "ready",
    });
    expect(pdfMaterial.extractedText).toContain("PDF paragraph.");

    const preview = await handleMaterialById(
      makeRequest(`/api/materials/${txtMaterial.id}`, { cookie: userA.cookie }),
      txtMaterial.id,
      testAuth,
      database,
      storage,
    );
    const previewMaterial = (await preview.json()).material;
    expect(previewMaterial.extractedText).toBe("Text file content.");
    expect(previewMaterial).not.toHaveProperty("storageKey");

    const deleted = await handleMaterialById(
      makeRequest(`/api/materials/${txtMaterial.id}`, { method: "DELETE", cookie: userA.cookie }),
      txtMaterial.id,
      testAuth,
      database,
      storage,
    );
    expect(deleted.status).toBe(200);
    await expect(storage.get(storedTxt.storageKey!)).rejects.toMatchObject({ code: "ENOENT" });

    const textDownload = await handleMaterialDownload(
      makeRequest(`/api/materials/${textMaterial.id}/download`, { cookie: userA.cookie }),
      textMaterial.id,
      testAuth,
      database,
      storage,
    );
    expect(textDownload.status).toBe(404);
  }, 30_000);

  it("rejects empty, oversized, mismatched and damaged files and reports scanned PDFs", async () => {
    const emptyFile = await handleProjectMaterials(
      uploadRequest(userA.projectId, userA.cookie, "empty.txt", new Uint8Array(), "text/plain"),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(emptyFile.status).toBe(400);

    const oversizedFile = await handleProjectMaterials(
      uploadRequest(
        userA.projectId,
        userA.cookie,
        "oversized.txt",
        new Uint8Array(20 * 1024 * 1024 + 1),
        "text/plain",
      ),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(oversizedFile.status).toBe(413);

    const falseMime = await handleProjectMaterials(
      uploadRequest(userA.projectId, userA.cookie, "fake.pdf", new TextEncoder().encode("plain text"), "application/pdf"),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(falseMime.status).toBe(415);

    const invalidEncoding = await handleProjectMaterials(
      uploadRequest(userA.projectId, userA.cookie, "invalid.txt", new Uint8Array([0xc3, 0x28]), "text/plain"),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(invalidEncoding.status).toBe(422);

    const corruptedPdf = await handleProjectMaterials(
      uploadRequest(userA.projectId, userA.cookie, "broken.pdf", Buffer.from("%PDF-broken"), "application/pdf"),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(corruptedPdf.status).toBe(201);
    expect((await corruptedPdf.json()).material.status).toBe("failed");

    const scannedPdf = await handleProjectMaterials(
      uploadRequest(userA.projectId, userA.cookie, "scan.pdf", makePdf(""), "application/pdf"),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(scannedPdf.status).toBe(201);
    const scannedMaterial = (await scannedPdf.json()).material;
    expect(scannedMaterial.status).toBe("failed");
    expect(scannedMaterial.errorMessage).toContain("OCR");

    const tooManyPages = await handleProjectMaterials(
      uploadRequest(
        userA.projectId,
        userA.cookie,
        "too-many-pages.pdf",
        makePdf("", 201),
        "application/pdf",
      ),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect((await tooManyPages.json()).material.errorMessage).toContain("200 страниц");

    const zipBomb = new JSZip();
    zipBomb.file("[Content_Types].xml", "<Types/>");
    zipBomb.file("word/document.xml", "X".repeat(26 * 1024 * 1024));
    const oversizedDocx = await zipBomb.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const rejectedDocx = await handleProjectMaterials(
      uploadRequest(
        userA.projectId,
        userA.cookie,
        "large.docx",
        oversizedDocx,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
      userA.projectId,
      testAuth,
      database,
      storage,
    );
    expect(rejectedDocx.status).toBe(413);
  }, 60_000);

  it("prevents cross-workspace project and material access", async () => {
    const ownerUpload = await handleProjectMaterials(
      uploadRequest(userB.projectId, userB.cookie, "private.txt", new TextEncoder().encode("Private B"), "text/plain"),
      userB.projectId,
      testAuth,
      database,
      storage,
    );
    expect(ownerUpload.status).toBe(201);
    const material = (await ownerUpload.json()).material;

    const otherProject = await handleProjectMaterials(
      makeRequest(`/api/projects/${userB.projectId}/materials`, { cookie: userA.cookie }),
      userB.projectId,
      testAuth,
      database,
      storage,
    );
    expect(otherProject.status).toBe(404);

    const otherMetadata = await handleMaterialById(
      makeRequest(`/api/materials/${material.id}`, { cookie: userA.cookie }),
      material.id,
      testAuth,
      database,
      storage,
    );
    expect(otherMetadata.status).toBe(404);

    const otherDownload = await handleMaterialDownload(
      makeRequest(`/api/materials/${material.id}/download`, { cookie: userA.cookie }),
      material.id,
      testAuth,
      database,
      storage,
    );
    expect(otherDownload.status).toBe(404);

    const otherDelete = await handleMaterialById(
      makeRequest(`/api/materials/${material.id}`, { method: "DELETE", cookie: userA.cookie }),
      material.id,
      testAuth,
      database,
      storage,
    );
    expect(otherDelete.status).toBe(404);

    const ownerRead = await handleMaterialById(
      makeRequest(`/api/materials/${material.id}`, { cookie: userB.cookie }),
      material.id,
      testAuth,
      database,
      storage,
    );
    expect(ownerRead.status).toBe(200);
  });
});
