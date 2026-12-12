import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { analysisResultSchema, ANALYSIS_SCHEMA_VERSION } from "@/lib/analysis-schema";
import type { Database } from "@/db/client";
import {
  materialAnalysisResults,
  materialProcessingJobs,
  projects,
  sourceMaterials,
  workspaces,
} from "@/db/schema";
import type { createAuth } from "@/lib/auth-config";
import {
  createMaterialProcessingJob,
  prepareMaterialText,
} from "@/lib/material-processing";
import { MaterialProcessingError, getSafeProcessingError } from "@/lib/material-processing-errors";
import {
  CHUNKER_VERSION,
  MOCK_PROVIDER_KEY,
  MOCK_PROVIDER_VERSION,
  NORMALIZER_VERSION,
  PIPELINE_VERSION,
} from "@/lib/processing-versions";

type ProcessingAuth = ReturnType<typeof createAuth>;

const materialIdSchema = z.uuid();

type MaterialAccess = {
  id: string;
  status: string;
  extractedText: string | null;
};

type OwnedMaterialContext = { material: MaterialAccess } | { response: Response };

type PublicJobFields = {
  id: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
};

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

function publicJob(job: PublicJobFields) {
  const safeError = getSafeProcessingError(job.errorCode);
  return {
    id: job.id,
    status: job.status,
    attempts: job.attempts,
    max_attempts: job.maxAttempts,
    created_at: job.createdAt.toISOString(),
    started_at: job.startedAt?.toISOString() ?? null,
    finished_at: job.finishedAt?.toISOString() ?? null,
    error_code: safeError.code,
    error_message: safeError.message,
  };
}

async function getOwnedMaterial(
  request: Request,
  materialId: string,
  auth: ProcessingAuth,
  database: Database,
): Promise<OwnedMaterialContext> {
  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
  });
  if (!session) {
    return { response: errorResponse("Необходима авторизация.", 401) };
  }

  const parsedId = materialIdSchema.safeParse(materialId);
  if (!parsedId.success) {
    return { response: errorResponse("Некорректный идентификатор материала.", 400) };
  }

  const [material] = await database
    .select({
      id: sourceMaterials.id,
      status: sourceMaterials.status,
      extractedText: sourceMaterials.extractedText,
    })
    .from(sourceMaterials)
    .innerJoin(projects, eq(sourceMaterials.projectId, projects.id))
    .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id))
    .where(and(
      eq(sourceMaterials.id, parsedId.data),
      eq(workspaces.userId, session.user.id),
    ))
    .limit(1);

  if (!material) {
    return { response: errorResponse("Материал не найден.", 404) };
  }
  return { material };
}

function checkMaterialReady(material: MaterialAccess): Response | undefined {
  if (material.status !== "ready") {
    return errorResponse("Материал ещё не готов к обработке.", 409);
  }
  if (material.extractedText === null) {
    return errorResponse("У материала отсутствует извлечённый текст.", 409);
  }
  return undefined;
}

function preparationError(error: unknown): Response {
  if (!(error instanceof MaterialProcessingError)) {
    throw error;
  }
  if (error.code === "EMPTY_CONTENT") {
    return errorResponse(error.message, 422);
  }
  if (error.code === "INVALID_MATERIAL" || error.code === "NORMALIZATION_ERROR") {
    return errorResponse(error.message, 422);
  }
  return errorResponse("Не удалось подготовить материал к обработке.", 500);
}

async function findActiveJob(database: Database, materialId: string) {
  const [job] = await database
    .select({
      id: materialProcessingJobs.id,
      status: materialProcessingJobs.status,
      attempts: materialProcessingJobs.attempts,
      maxAttempts: materialProcessingJobs.maxAttempts,
      createdAt: materialProcessingJobs.createdAt,
      startedAt: materialProcessingJobs.startedAt,
      finishedAt: materialProcessingJobs.finishedAt,
      errorCode: materialProcessingJobs.errorCode,
    })
    .from(materialProcessingJobs)
    .where(and(
      eq(materialProcessingJobs.materialId, materialId),
      inArray(materialProcessingJobs.status, ["queued", "running"]),
    ))
    .orderBy(desc(materialProcessingJobs.createdAt))
    .limit(1);
  return job;
}

async function findLatestJob(database: Database, materialId: string) {
  const [job] = await database
    .select({
      id: materialProcessingJobs.id,
      status: materialProcessingJobs.status,
      attempts: materialProcessingJobs.attempts,
      maxAttempts: materialProcessingJobs.maxAttempts,
      createdAt: materialProcessingJobs.createdAt,
      startedAt: materialProcessingJobs.startedAt,
      finishedAt: materialProcessingJobs.finishedAt,
      errorCode: materialProcessingJobs.errorCode,
      contentSha256: materialProcessingJobs.contentSha256,
      pipelineVersion: materialProcessingJobs.pipelineVersion,
      normalizerVersion: materialProcessingJobs.normalizerVersion,
      chunkerVersion: materialProcessingJobs.chunkerVersion,
      providerKey: materialProcessingJobs.providerKey,
      providerVersion: materialProcessingJobs.providerVersion,
      modelId: materialProcessingJobs.modelId,
    })
    .from(materialProcessingJobs)
    .where(eq(materialProcessingJobs.materialId, materialId))
    .orderBy(desc(materialProcessingJobs.createdAt), desc(materialProcessingJobs.id))
    .limit(1);
  return job;
}

async function findReusableResult(
  database: Database,
  materialId: string,
  fingerprint: string,
  jobId?: string,
) {
  const providerModelFilter = isNull(materialProcessingJobs.modelId);
  const filters = [
    eq(materialProcessingJobs.materialId, materialId),
    eq(materialProcessingJobs.status, "succeeded"),
    eq(materialProcessingJobs.contentSha256, fingerprint),
    eq(materialProcessingJobs.pipelineVersion, PIPELINE_VERSION),
    eq(materialProcessingJobs.normalizerVersion, NORMALIZER_VERSION),
    eq(materialProcessingJobs.chunkerVersion, CHUNKER_VERSION),
    eq(materialProcessingJobs.providerKey, MOCK_PROVIDER_KEY),
    eq(materialProcessingJobs.providerVersion, MOCK_PROVIDER_VERSION),
    providerModelFilter,
    eq(materialAnalysisResults.schemaVersion, ANALYSIS_SCHEMA_VERSION),
  ];
  if (jobId) {
    filters.push(eq(materialProcessingJobs.id, jobId));
  }

  const matches = await database
    .select({
      jobId: materialProcessingJobs.id,
      status: materialProcessingJobs.status,
      attempts: materialProcessingJobs.attempts,
      maxAttempts: materialProcessingJobs.maxAttempts,
      createdAt: materialProcessingJobs.createdAt,
      startedAt: materialProcessingJobs.startedAt,
      finishedAt: materialProcessingJobs.finishedAt,
      errorCode: materialProcessingJobs.errorCode,
      resultId: materialAnalysisResults.id,
      resultJson: materialAnalysisResults.resultJson,
    })
    .from(materialAnalysisResults)
    .innerJoin(
      materialProcessingJobs,
      eq(materialAnalysisResults.jobId, materialProcessingJobs.id),
    )
    .where(and(...filters))
    .orderBy(desc(materialProcessingJobs.finishedAt), desc(materialAnalysisResults.createdAt));

  for (const match of matches) {
    const parsed = analysisResultSchema.safeParse(match.resultJson);
    if (
      parsed.success &&
      parsed.data.provider.key === MOCK_PROVIDER_KEY &&
      parsed.data.provider.model === null &&
      parsed.data.pipelineVersion === PIPELINE_VERSION
    ) {
      return {
        job: {
          id: match.jobId,
          status: match.status,
          attempts: match.attempts,
          maxAttempts: match.maxAttempts,
          createdAt: match.createdAt,
          startedAt: match.startedAt,
          finishedAt: match.finishedAt,
          errorCode: match.errorCode,
        },
        resultId: match.resultId,
      };
    }
  }

  return undefined;
}

function reusableResultResponse(reusable: Awaited<ReturnType<typeof findReusableResult>>): Response {
  if (!reusable) {
    return errorResponse("Результат анализа не найден.", 404);
  }
  return jsonResponse({
    job: publicJob(reusable.job),
    result_id: reusable.resultId,
    reused: true,
  });
}

async function activeJobResponse(database: Database, materialId: string): Promise<Response | undefined> {
  const activeJob = await findActiveJob(database, materialId);
  return activeJob
    ? jsonResponse({ job: publicJob(activeJob), reused: true })
    : undefined;
}

async function handleJobCreateError(
  error: unknown,
  database: Database,
  materialId: string,
): Promise<Response> {
  if (error instanceof MaterialProcessingError && error.code === "ACTIVE_JOB_EXISTS") {
    return (await activeJobResponse(database, materialId))
      ?? errorResponse("Не удалось получить активную задачу.", 409);
  }
  if (error instanceof MaterialProcessingError) {
    if (error.code === "EMPTY_CONTENT") {
      return errorResponse(error.message, 422);
    }
    if (error.code === "INVALID_MATERIAL" || error.code === "NORMALIZATION_ERROR") {
      return errorResponse(error.message, 422);
    }
    if (error.code === "PERSISTENCE_ERROR") {
      return errorResponse("Не удалось создать задачу обработки.", 500);
    }
  }
  throw error;
}

export async function handleMaterialProcessing(
  request: Request,
  materialId: string,
  auth: ProcessingAuth,
  database: Database,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") {
    return errorResponse("Метод не поддерживается.", 405);
  }
  const access = await getOwnedMaterial(request, materialId, auth, database);
  if ("response" in access) {
    return access.response;
  }

  if (request.method === "GET") {
    const [job] = await database
      .select({
        id: materialProcessingJobs.id,
        status: materialProcessingJobs.status,
        attempts: materialProcessingJobs.attempts,
        maxAttempts: materialProcessingJobs.maxAttempts,
        createdAt: materialProcessingJobs.createdAt,
        startedAt: materialProcessingJobs.startedAt,
        finishedAt: materialProcessingJobs.finishedAt,
        errorCode: materialProcessingJobs.errorCode,
      })
      .from(materialProcessingJobs)
      .where(eq(materialProcessingJobs.materialId, access.material.id))
      .orderBy(desc(materialProcessingJobs.createdAt), desc(materialProcessingJobs.id))
      .limit(1);
    return jsonResponse({ job: job ? publicJob(job) : null });
  }

  const notReady = checkMaterialReady(access.material);
  if (notReady) {
    return notReady;
  }

  let prepared: ReturnType<typeof prepareMaterialText>;
  try {
    prepared = prepareMaterialText(access.material.status, access.material.extractedText);
  } catch (error) {
    return preparationError(error);
  }

  const active = await activeJobResponse(database, access.material.id);
  if (active) {
    return active;
  }

  const reusable = await findReusableResult(
    database,
    access.material.id,
    prepared.fingerprint,
  );
  if (reusable) {
    return reusableResultResponse(reusable);
  }

  try {
    const job = await createMaterialProcessingJob(database, access.material.id, {
      providerKey: MOCK_PROVIDER_KEY,
      providerVersion: MOCK_PROVIDER_VERSION,
      modelId: null,
    });
    return jsonResponse({ job: publicJob(job), reused: false }, 202);
  } catch (error) {
    return handleJobCreateError(error, database, access.material.id);
  }
}

export async function handleMaterialProcessingRetry(
  request: Request,
  materialId: string,
  auth: ProcessingAuth,
  database: Database,
): Promise<Response> {
  if (request.method !== "POST") {
    return errorResponse("Метод не поддерживается.", 405);
  }
  const access = await getOwnedMaterial(request, materialId, auth, database);
  if ("response" in access) {
    return access.response;
  }

  const active = await activeJobResponse(database, access.material.id);
  if (active) {
    return active;
  }

  const notReady = checkMaterialReady(access.material);
  if (notReady) {
    return notReady;
  }

  let prepared: ReturnType<typeof prepareMaterialText>;
  try {
    prepared = prepareMaterialText(access.material.status, access.material.extractedText);
  } catch (error) {
    return preparationError(error);
  }

  const latest = await findLatestJob(database, access.material.id);
  if (!latest) {
    return errorResponse("Для материала ещё нет задачи обработки.", 409);
  }

  if (latest.status === "succeeded") {
    const matchesCurrentVersions =
      latest.contentSha256 === prepared.fingerprint &&
      latest.pipelineVersion === PIPELINE_VERSION &&
      latest.normalizerVersion === NORMALIZER_VERSION &&
      latest.chunkerVersion === CHUNKER_VERSION &&
      latest.providerKey === MOCK_PROVIDER_KEY &&
      latest.providerVersion === MOCK_PROVIDER_VERSION &&
      latest.modelId === null;
    if (!matchesCurrentVersions) {
      return errorResponse("Повтор разрешён только для последней неудачной задачи.", 409);
    }

    const reusable = await findReusableResult(
      database,
      access.material.id,
      prepared.fingerprint,
      latest.id,
    );
    return reusable
      ? reusableResultResponse(reusable)
      : jsonResponse({ job: publicJob(latest), result_id: null, reused: true });
  }

  if (latest.status !== "failed") {
    return jsonResponse({ job: publicJob(latest), reused: true });
  }
  if (latest.attempts >= latest.maxAttempts) {
    return errorResponse("Достигнут лимит попыток обработки.", 409);
  }

  try {
    const retry = await createMaterialProcessingJob(database, access.material.id, {
      providerKey: MOCK_PROVIDER_KEY,
      providerVersion: MOCK_PROVIDER_VERSION,
      modelId: null,
      retryOfJobId: latest.id,
      attempts: latest.attempts,
      maxAttempts: latest.maxAttempts,
    });
    return jsonResponse({ job: publicJob(retry), reused: false }, 202);
  } catch (error) {
    return handleJobCreateError(error, database, access.material.id);
  }
}

export async function handleMaterialAnalysis(
  request: Request,
  materialId: string,
  auth: ProcessingAuth,
  database: Database,
): Promise<Response> {
  if (request.method !== "GET") {
    return errorResponse("Метод не поддерживается.", 405);
  }
  const access = await getOwnedMaterial(request, materialId, auth, database);
  if ("response" in access) {
    return access.response;
  }

  const active = await findActiveJob(database, access.material.id);
  if (active) {
    return errorResponse("Обработка материала ещё выполняется.", 409);
  }

  const [row] = await database
    .select({
      schemaVersion: materialAnalysisResults.schemaVersion,
      resultJson: materialAnalysisResults.resultJson,
    })
    .from(materialAnalysisResults)
    .innerJoin(
      materialProcessingJobs,
      eq(materialAnalysisResults.jobId, materialProcessingJobs.id),
    )
    .where(and(
      eq(materialProcessingJobs.materialId, access.material.id),
      eq(materialProcessingJobs.status, "succeeded"),
    ))
    .orderBy(desc(materialProcessingJobs.finishedAt), desc(materialAnalysisResults.createdAt))
    .limit(1);

  if (!row) {
    return errorResponse("У материала пока нет успешного результата анализа.", 404);
  }
  if (row.schemaVersion !== ANALYSIS_SCHEMA_VERSION) {
    return errorResponse("Сохранённый результат анализа имеет неподдерживаемую схему.", 500);
  }

  const parsed = analysisResultSchema.safeParse(row.resultJson);
  if (!parsed.success) {
    return errorResponse("Сохранённый результат анализа повреждён.", 500);
  }

  const safe = stripTechnicalMetadata(parsed.data);
  return jsonResponse({ analysis: safe });
}

function stripTechnicalMetadata(analysis: z.infer<typeof analysisResultSchema>): Omit<
  z.infer<typeof analysisResultSchema>,
  "schemaVersion" | "pipelineVersion"
> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { schemaVersion: _sv, pipelineVersion: _pv, ...rest } = analysis;
  return rest;
}
