import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { materialProcessingJobs, projects, sourceMaterials, workspaces } from "@/db/schema";
import type { createAuth } from "@/lib/auth-config";
import {
  MAX_EXTRACTED_TEXT_BYTES,
  MAX_JSON_REQUEST_BYTES,
  MAX_MULTIPART_REQUEST_BYTES,
  MAX_SOURCE_FILE_BYTES,
  MaterialProcessingError,
  detectFileType,
  extractSourceText,
} from "@/lib/source-extraction";
import { LocalStorageAdapter, type StorageAdapter } from "@/lib/source-storage";

type MaterialsAuth = ReturnType<typeof createAuth>;

const uuidSchema = z.uuid();
const titleSchema = z.string().trim().min(1, "Название материала обязательно.").max(200);
const pastedTextSchema = z.string().min(1).refine((value) => value.trim().length > 0, {
  message: "Текст материала не может быть пустым.",
});
const pastedMaterialSchema = z.object({ title: titleSchema, text: pastedTextSchema }).strict();
const MAX_FILE_BYTES = MAX_SOURCE_FILE_BYTES;

type OwnerContext = { userId: string } | { response: Response };

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, { status });
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

async function getOwnerContext(request: Request, auth: MaterialsAuth): Promise<OwnerContext> {
  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
  });

  if (!session) {
    return { response: errorResponse("Необходима авторизация.", 401) };
  }

  return { userId: session.user.id };
}

async function getOwnedProject(
  projectId: string,
  userId: string,
  database: Database,
): Promise<boolean> {
  const [project] = await database
    .select({ id: projects.id })
    .from(projects)
    .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id))
    .where(and(eq(projects.id, projectId), eq(workspaces.userId, userId)))
    .limit(1);

  return Boolean(project);
}

async function readLimitedBody(request: Request, limit: number): Promise<Uint8Array | Response> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > limit) {
    return errorResponse("Размер запроса превышает допустимый лимит.", 413);
  }

  if (!request.body) {
    return new Uint8Array();
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return errorResponse("Размер запроса превышает допустимый лимит.", 413);
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function parseJsonBody(request: Request): Promise<unknown | Response> {
  const body = await readLimitedBody(request, MAX_JSON_REQUEST_BYTES);
  if (body instanceof Response) {
    return body;
  }

  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      return errorResponse("Некорректный JSON или кодировка запроса.", 400);
    }
    throw error;
  }
}

async function parseMultipartBody(request: Request): Promise<FormData | Response> {
  const body = await readLimitedBody(request, MAX_MULTIPART_REQUEST_BYTES);
  if (body instanceof Response) {
    return body;
  }

  try {
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    const boundedRequest = new Request(request.url, {
      method: "POST",
      headers,
      body: Buffer.from(body),
    });
    return await boundedRequest.formData();
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError) {
      return errorResponse("Некорректная multipart-форма.", 400);
    }
    throw error;
  }
}

function isFileValue(value: FormDataEntryValue | null): value is File {
  return value !== null && typeof value !== "string" && typeof value.arrayBuffer === "function";
}

function safeFilename(filename: string): string {
  const leafName = filename.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = Array.from(leafName.replace(/[\u0000-\u001f\u007f]/g, "").trim())
    .slice(0, 255)
    .join("");
  return cleaned || "material";
}

function titleFromFilename(filename: string): string {
  const title = filename.replace(/\.[^.]+$/, "").trim();
  return title.slice(0, 200) || "Исходный материал";
}

function publicFilenameHeader(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\;]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function materialError(error: unknown): Response {
  if (error instanceof MaterialProcessingError) {
    return errorResponse(error.message, error.status);
  }
  throw error;
}

function publicMaterial(material: typeof sourceMaterials.$inferSelect) {
  const { storageKey: _storageKey, ...publicFields } = material;
  void _storageKey;
  return publicFields;
}

export async function handleProjectMaterials(
  request: Request,
  projectId: string,
  auth: MaterialsAuth,
  database: Database,
  storage: StorageAdapter = new LocalStorageAdapter(),
): Promise<Response> {
  const owner = await getOwnerContext(request, auth);
  if ("response" in owner) {
    return owner.response;
  }

  const parsedProjectId = uuidSchema.safeParse(projectId);
  if (!parsedProjectId.success) {
    return errorResponse("Некорректный идентификатор проекта.", 400);
  }
  if (!(await getOwnedProject(parsedProjectId.data, owner.userId, database))) {
    return errorResponse("Проект не найден.", 404);
  }

  if (request.method === "GET") {
    const materials = await database
      .select({
        id: sourceMaterials.id,
        projectId: sourceMaterials.projectId,
        title: sourceMaterials.title,
        sourceType: sourceMaterials.sourceType,
        originalFilename: sourceMaterials.originalFilename,
        fileSizeBytes: sourceMaterials.fileSizeBytes,
        mimeType: sourceMaterials.mimeType,
        status: sourceMaterials.status,
        errorMessage: sourceMaterials.errorMessage,
        createdAt: sourceMaterials.createdAt,
        updatedAt: sourceMaterials.updatedAt,
      })
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, parsedProjectId.data))
      .orderBy(desc(sourceMaterials.createdAt));

    const latestJobByMaterial = new Map<string, string>();
    if (materials.length > 0) {
      const rankedJobs = database
        .select({
          materialId: materialProcessingJobs.materialId,
          status: materialProcessingJobs.status,
          rowNumber: sql<number>`row_number() over (
            partition by ${materialProcessingJobs.materialId}
            order by ${materialProcessingJobs.createdAt} desc, ${materialProcessingJobs.id} desc
          )`.as("row_number"),
        })
        .from(materialProcessingJobs)
        .where(inArray(
          materialProcessingJobs.materialId,
          materials.map((material) => material.id),
        ))
        .as("ranked_processing_jobs");
      const jobs = await database
        .select({
          materialId: rankedJobs.materialId,
          status: rankedJobs.status,
        })
        .from(rankedJobs)
        .where(eq(rankedJobs.rowNumber, 1));

      for (const job of jobs) {
        if (!latestJobByMaterial.has(job.materialId)) {
          latestJobByMaterial.set(job.materialId, job.status);
        }
      }
    }

    return jsonResponse({
      materials: materials.map((material) => ({
        ...material,
        processingStatus: latestJobByMaterial.get(material.id) ?? null,
      })),
    });
  }

  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType === "application/json") {
    const body = await parseJsonBody(request);
    if (body instanceof Response) {
      return body;
    }

    const parsed = pastedMaterialSchema.safeParse(body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message ?? "Проверьте данные материала.", 400);
    }

    const fileSizeBytes = Buffer.byteLength(parsed.data.text, "utf8");
    if (fileSizeBytes > MAX_EXTRACTED_TEXT_BYTES) {
      return errorResponse("Текст материала не должен превышать 1 MiB.", 413);
    }

    const [material] = await database
      .insert(sourceMaterials)
      .values({
        projectId: parsedProjectId.data,
        title: parsed.data.title,
        sourceType: "text",
        extractedText: parsed.data.text,
        fileSizeBytes,
        mimeType: "text/plain; charset=utf-8",
        status: "ready",
      })
      .returning();

    return jsonResponse({ material: publicMaterial(material) }, { status: 201 });
  }

  if (contentType !== "multipart/form-data") {
    return errorResponse("Отправьте JSON с текстом или multipart/form-data с файлом.", 415);
  }

  const form = await parseMultipartBody(request);
  if (form instanceof Response) {
    return form;
  }

  const allowedFields = new Set(["file", "title"]);
  if ([...form.keys()].some((key) => !allowedFields.has(key)) || form.getAll("file").length !== 1) {
    return errorResponse("Форма должна содержать один файл и необязательное название.", 400);
  }

  const file = form.get("file");
  if (!isFileValue(file)) {
    return errorResponse("Выберите файл для загрузки.", 400);
  }
  if (file.size === 0) {
    return errorResponse("Файл пуст.", 400);
  }
  if (file.size > MAX_FILE_BYTES) {
    return errorResponse("Размер файла не должен превышать 20 MiB.", 413);
  }

  const originalFilename = safeFilename(file.name);
  const titleInput = form.get("title");
  if (titleInput !== null && typeof titleInput !== "string") {
    return errorResponse("Название материала должно быть текстом.", 400);
  }
  const titleResult = titleSchema.safeParse(
    typeof titleInput === "string" && titleInput.trim()
      ? titleInput
      : titleFromFilename(originalFilename),
  );
  if (!titleResult.success) {
    return errorResponse(titleResult.error.issues[0]?.message ?? "Проверьте название материала.", 400);
  }

  const content = new Uint8Array(await file.arrayBuffer());
  let sourceType: Exclude<(typeof sourceMaterials.$inferSelect)["sourceType"], "text">;
  try {
    sourceType = detectFileType(originalFilename, file.type, content);
  } catch (error) {
    return materialError(error);
  }

  const storageKey = randomUUID();
  await storage.put(storageKey, content);

  let material: typeof sourceMaterials.$inferSelect;
  try {
    [material] = await database
      .insert(sourceMaterials)
      .values({
        projectId: parsedProjectId.data,
        title: titleResult.data,
        sourceType,
        originalFilename,
        storageKey,
        fileSizeBytes: file.size,
        mimeType: sourceType === "txt"
          ? "text/plain"
          : sourceType === "docx"
            ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            : "application/pdf",
        status: "processing",
      })
      .returning();
  } catch (error) {
    try {
      await storage.delete(storageKey);
    } catch (cleanupError) {
      const code = cleanupError instanceof Error && "code" in cleanupError
        ? String(cleanupError.code)
        : "unknown";
      console.error("Unable to clean up an untracked source file.", { storageKey, code });
    }
    throw error;
  }

  try {
    const extractedText = await extractSourceText(sourceType, content);
    const [updated] = await database
      .update(sourceMaterials)
      .set({ extractedText, status: "ready", errorMessage: null, updatedAt: new Date() })
      .where(eq(sourceMaterials.id, material.id))
      .returning();
    material = updated;
  } catch (error) {
    if (!(error instanceof MaterialProcessingError)) {
      throw error;
    }
    const [failed] = await database
      .update(sourceMaterials)
      .set({ status: "failed", errorMessage: error.message, updatedAt: new Date() })
      .where(eq(sourceMaterials.id, material.id))
      .returning();
    material = failed;
  }

  return jsonResponse({ material: publicMaterial(material) }, { status: 201 });
}

async function getOwnedMaterial(
  id: string,
  userId: string,
  database: Database,
): Promise<typeof sourceMaterials.$inferSelect | undefined> {
  const [material] = await database
    .select({
      id: sourceMaterials.id,
      projectId: sourceMaterials.projectId,
      title: sourceMaterials.title,
      sourceType: sourceMaterials.sourceType,
      originalFilename: sourceMaterials.originalFilename,
      storageKey: sourceMaterials.storageKey,
      extractedText: sourceMaterials.extractedText,
      fileSizeBytes: sourceMaterials.fileSizeBytes,
      mimeType: sourceMaterials.mimeType,
      status: sourceMaterials.status,
      errorMessage: sourceMaterials.errorMessage,
      createdAt: sourceMaterials.createdAt,
      updatedAt: sourceMaterials.updatedAt,
    })
    .from(sourceMaterials)
    .innerJoin(projects, eq(sourceMaterials.projectId, projects.id))
    .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id))
    .where(and(eq(sourceMaterials.id, id), eq(workspaces.userId, userId)))
    .limit(1);

  return material;
}

export async function handleMaterialById(
  request: Request,
  materialId: string,
  auth: MaterialsAuth,
  database: Database,
  storage: StorageAdapter = new LocalStorageAdapter(),
): Promise<Response> {
  const owner = await getOwnerContext(request, auth);
  if ("response" in owner) {
    return owner.response;
  }

  const parsedId = uuidSchema.safeParse(materialId);
  if (!parsedId.success) {
    return errorResponse("Некорректный идентификатор материала.", 400);
  }

  const material = await getOwnedMaterial(parsedId.data, owner.userId, database);
  if (!material) {
    return errorResponse("Материал не найден.", 404);
  }

  if (request.method === "GET") {
    return jsonResponse({ material: publicMaterial(material) });
  }

  let contentToRestore: Buffer | undefined;
  if (material.storageKey) {
    try {
      contentToRestore = await storage.get(material.storageKey);
      await storage.delete(material.storageKey);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        contentToRestore = undefined;
      } else {
        return errorResponse("Не удалось удалить файл материала.", 500);
      }
    }
  }

  let deleted: { id: string } | undefined;
  try {
    [deleted] = await database
      .delete(sourceMaterials)
      .where(and(
        eq(sourceMaterials.id, parsedId.data),
        eq(sourceMaterials.projectId, material.projectId),
      ))
      .returning({ id: sourceMaterials.id });
  } catch (error) {
    if (material.storageKey && contentToRestore) {
      try {
        await storage.put(material.storageKey, contentToRestore);
      } catch (restoreError) {
        const code = restoreError instanceof Error && "code" in restoreError
          ? String(restoreError.code)
          : "unknown";
        console.error("Unable to restore a source file after database deletion failed.", {
          storageKey: material.storageKey,
          code,
        });
      }
    }
    throw error;
  }

  return deleted
    ? jsonResponse({ message: "Материал удалён." })
    : errorResponse("Материал не найден.", 404);
}

export async function handleMaterialDownload(
  request: Request,
  materialId: string,
  auth: MaterialsAuth,
  database: Database,
  storage: StorageAdapter = new LocalStorageAdapter(),
): Promise<Response> {
  const owner = await getOwnerContext(request, auth);
  if ("response" in owner) {
    return owner.response;
  }

  const parsedId = uuidSchema.safeParse(materialId);
  if (!parsedId.success) {
    return errorResponse("Некорректный идентификатор материала.", 400);
  }

  const material = await getOwnedMaterial(parsedId.data, owner.userId, database);
  if (!material) {
    return errorResponse("Материал не найден.", 404);
  }
  if (!material.storageKey || !material.originalFilename) {
    return errorResponse("У этого материала нет исходного файла.", 404);
  }

  try {
    const content = await storage.get(material.storageKey);
    return new Response(new Uint8Array(content), {
      headers: {
        "Content-Type": material.mimeType,
        "Content-Disposition": publicFilenameHeader(material.originalFilename),
        "Content-Length": String(content.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return errorResponse("Исходный файл не найден.", 404);
    }
    return errorResponse("Не удалось скачать исходный файл.", 500);
  }
}

export const sourceMaterialLimits = {
  maxFileBytes: MAX_FILE_BYTES,
  maxExtractedTextBytes: MAX_EXTRACTED_TEXT_BYTES,
};
