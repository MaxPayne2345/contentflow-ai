import { and, eq } from "drizzle-orm";
import { analysisResultSchema, ANALYSIS_SCHEMA_VERSION, MAX_ANALYSIS_TEXT_OFFSET } from "@/lib/analysis-schema";
import {
  AIProviderError,
  type AIProvider,
  type ProviderAnalysisOutput,
  type ProviderMetadata,
  type ProviderOptions,
} from "@/lib/ai-provider";
import { chunkText } from "@/lib/text-chunker";
import { normalizeText } from "@/lib/text-normalizer";
import { fingerprintNormalizedText } from "@/lib/processing-fingerprint";
import { MaterialProcessingError } from "@/lib/material-processing-errors";
import {
  CHUNKER_VERSION,
  MAX_PROCESSING_CHUNKS,
  NORMALIZER_VERSION,
  PIPELINE_VERSION,
} from "@/lib/processing-versions";
import { resolveProviderByMetadata, type JobProviderMetadata } from "@/lib/provider-factory";
import { materialAnalysisResults, materialProcessingJobs, sourceMaterials } from "@/db/schema";
import type { Database } from "@/db/client";

export type PreparedMaterial = {
  normalizedText: string;
  fingerprint: string;
  chunks: ReturnType<typeof chunkText>;
};

export type CreateMaterialProcessingJobOptions = {
  /** Explicit provider instance (used by tests and direct callers). */
  provider?: AIProvider;
  /** Provider metadata for factory resolution (used by API). */
  providerKey?: string;
  providerVersion?: string;
  modelId?: string | null;
  retryOfJobId?: string;
  attempts?: number;
  maxAttempts?: number;
};

/** A worker supplies the current lease token; finalization verifies it with a conditional UPDATE. */
export type ProcessingJobLease = {
  jobId: string;
  leaseToken: string;
  providerKey: string;
  providerVersion: string;
  modelId: string | null;
  provider?: AIProvider;
  providerOptions?: ProviderOptions;
  deferFailurePersistence?: boolean;
};

function assertProviderMetadata(provider: AIProvider): Readonly<ProviderMetadata> {
  const metadata = provider.metadata;
  if (
    !metadata ||
    typeof metadata.key !== "string" ||
    !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(metadata.key) ||
    typeof metadata.version !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(metadata.version) ||
    (metadata.mode !== "deterministic_mock" && metadata.mode !== "model") ||
    (metadata.model !== null && (typeof metadata.model !== "string" || metadata.model.length > 128))
  ) {
    throw new MaterialProcessingError("PROVIDER_ERROR");
  }

  return metadata;
}

export function prepareMaterialText(status: string, extractedText: string | null): PreparedMaterial {
  if (status !== "ready" || extractedText === null) {
    throw new MaterialProcessingError("INVALID_MATERIAL");
  }

  let normalizedText: string;
  let chunks: ReturnType<typeof chunkText>;
  try {
    normalizedText = normalizeText(extractedText);
    if (!normalizedText.trim()) {
      throw new MaterialProcessingError("EMPTY_CONTENT");
    }
    if (normalizedText.length > MAX_ANALYSIS_TEXT_OFFSET) {
      throw new MaterialProcessingError("INVALID_MATERIAL");
    }

    chunks = chunkText(normalizedText);
    if (chunks.length === 0 || chunks.length > MAX_PROCESSING_CHUNKS) {
      throw new MaterialProcessingError("INVALID_MATERIAL");
    }
  } catch (error) {
    if (error instanceof MaterialProcessingError) {
      throw error;
    }
    throw new MaterialProcessingError("NORMALIZATION_ERROR");
  }

  return {
    normalizedText,
    fingerprint: fingerprintNormalizedText(normalizedText),
    chunks,
  };
}

async function loadMaterial(database: Database, materialId: string) {
  try {
    const [material] = await database
      .select({
        status: sourceMaterials.status,
        extractedText: sourceMaterials.extractedText,
      })
      .from(sourceMaterials)
      .where(eq(sourceMaterials.id, materialId))
      .limit(1);
    return material;
  } catch {
    throw new MaterialProcessingError("PERSISTENCE_ERROR");
  }
}

function assertSupportedVersions(
  job: {
    pipelineVersion: string;
    normalizerVersion: string;
    chunkerVersion: string;
    providerKey: string;
    providerVersion: string;
    modelId: string | null;
  },
  metadata: Readonly<ProviderMetadata>,
): void {
  if (
    job.pipelineVersion !== PIPELINE_VERSION ||
    job.normalizerVersion !== NORMALIZER_VERSION ||
    job.chunkerVersion !== CHUNKER_VERSION ||
    job.providerKey !== metadata.key ||
    job.providerVersion !== metadata.version ||
    job.modelId !== metadata.model
  ) {
    throw new MaterialProcessingError("UNSUPPORTED_VERSION");
  }
}

async function persistFailure(
  database: Database,
  jobId: string,
  leaseToken: string,
  error: MaterialProcessingError,
): Promise<void> {
  let updated: Array<{ id: string }>;
  try {
    updated = await database
      .update(materialProcessingJobs)
      .set({
        status: "failed",
        errorCode: error.code,
        errorMessage: error.message,
        finishedAt: new Date(),
        lockedUntil: null,
        leaseToken: null,
      })
      .where(and(
        eq(materialProcessingJobs.id, jobId),
        eq(materialProcessingJobs.status, "running"),
        eq(materialProcessingJobs.leaseToken, leaseToken),
      ))
      .returning({ id: materialProcessingJobs.id });
  } catch {
    throw new MaterialProcessingError("PERSISTENCE_ERROR");
  }

  if (updated.length !== 1) {
    throw new MaterialProcessingError("STALE_LEASE");
  }
}

async function persistSuccess(
  database: Database,
  jobId: string,
  leaseToken: string,
  prepared: PreparedMaterial,
  metadata: Readonly<ProviderMetadata>,
  result: ReturnType<typeof analysisResultSchema.parse>,
): Promise<void> {
  try {
    await database.transaction(async (transaction) => {
      const updated = await transaction
        .update(materialProcessingJobs)
        .set({
          status: "succeeded",
          contentSha256: prepared.fingerprint,
          pipelineVersion: PIPELINE_VERSION,
          normalizerVersion: NORMALIZER_VERSION,
          chunkerVersion: CHUNKER_VERSION,
          providerKey: metadata.key,
          providerVersion: metadata.version,
          modelId: metadata.model,
          errorCode: null,
          errorMessage: null,
          finishedAt: new Date(),
          lockedUntil: null,
          leaseToken: null,
        })
        .where(and(
          eq(materialProcessingJobs.id, jobId),
          eq(materialProcessingJobs.status, "running"),
          eq(materialProcessingJobs.leaseToken, leaseToken),
        ))
        .returning({ id: materialProcessingJobs.id });

      if (updated.length !== 1) {
        throw new MaterialProcessingError("STALE_LEASE");
      }

      await transaction.insert(materialAnalysisResults).values({
        jobId,
        schemaVersion: ANALYSIS_SCHEMA_VERSION,
        resultJson: result,
      });
    });
  } catch (error) {
    if (error instanceof MaterialProcessingError && error.code === "STALE_LEASE") {
      throw error;
    }
    throw new MaterialProcessingError("PERSISTENCE_ERROR");
  }
}

function providerOutputForResult(
  output: ProviderAnalysisOutput,
  metadata: Readonly<ProviderMetadata>,
  pipelineVersion: string,
) {
  const candidate: unknown = {
    ...output,
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    pipelineVersion,
    provider: {
      key: metadata.key,
      model: metadata.model,
    },
  };
  const parsed = analysisResultSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new MaterialProcessingError("INVALID_PROVIDER_OUTPUT");
  }
  return parsed.data;
}

function isActiveJobUniqueViolation(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth += 1) {
    const details = current as Record<string, unknown>;
    if (
      details.code === "23505" &&
      (details.constraint_name === "material_processing_jobs_active_per_material_unique" ||
        details.constraint === "material_processing_jobs_active_per_material_unique")
    ) {
      return true;
    }
    current = details.cause;
  }
  return false;
}

export async function createMaterialProcessingJob(
  database: Database,
  materialId: string,
  options: CreateMaterialProcessingJobOptions = {},
) {
  let metadata: Readonly<ProviderMetadata>;

  if (options.provider) {
    // Explicit provider passed (tests, direct callers).
    metadata = assertProviderMetadata(options.provider);
  } else {
    // Resolve via Factory from stored metadata.
    const factoryMetadata: JobProviderMetadata = {
      providerKey: options.providerKey ?? "",
      providerVersion: options.providerVersion ?? "",
      modelId: options.modelId ?? null,
    };
    const resolvedProvider = resolveProviderByMetadata(factoryMetadata);
    metadata = assertProviderMetadata(resolvedProvider);
  }

  const material = await loadMaterial(database, materialId);
  if (!material) {
    throw new MaterialProcessingError("INVALID_MATERIAL");
  }
  const prepared = prepareMaterialText(material.status, material.extractedText);

  try {
    const [job] = await database
      .insert(materialProcessingJobs)
      .values({
        materialId,
        status: "queued",
        contentSha256: prepared.fingerprint,
        pipelineVersion: PIPELINE_VERSION,
        normalizerVersion: NORMALIZER_VERSION,
        chunkerVersion: CHUNKER_VERSION,
        providerKey: metadata.key,
        providerVersion: metadata.version,
        modelId: metadata.model,
        retryOfJobId: options.retryOfJobId,
        attempts: options.attempts,
        maxAttempts: options.maxAttempts,
      })
      .returning();
    return job;
  } catch (error) {
    if (isActiveJobUniqueViolation(error)) {
      throw new MaterialProcessingError("ACTIVE_JOB_EXISTS");
    }
    throw new MaterialProcessingError("PERSISTENCE_ERROR");
  }
}

export async function runMaterialProcessingJob(
  database: Database,
  lease: ProcessingJobLease,
): Promise<ReturnType<typeof analysisResultSchema.parse>> {
  if (lease.providerOptions?.signal?.aborted) {
    throw new MaterialProcessingError("STALE_LEASE");
  }

  // Resolve provider via Factory from job metadata.
  // If an explicit provider is passed, validate its metadata against the job.
  let provider: AIProvider;
  if (lease.provider) {
    const factoryMetadata: JobProviderMetadata = {
      providerKey: lease.providerKey,
      providerVersion: lease.providerVersion,
      modelId: lease.modelId,
    };
    const expectedProvider = resolveProviderByMetadata(factoryMetadata);
    if (lease.provider.metadata.key !== expectedProvider.metadata.key) {
      throw new MaterialProcessingError("PROVIDER_CONFIGURATION_MISSING");
    }
    provider = lease.provider;
  } else {
    const factoryMetadata: JobProviderMetadata = {
      providerKey: lease.providerKey,
      providerVersion: lease.providerVersion,
      modelId: lease.modelId,
    };
    provider = resolveProviderByMetadata(factoryMetadata);
  }

  let job: {
    id: string;
    materialId: string;
    status: "queued" | "running" | "succeeded" | "failed";
    contentSha256: string;
    pipelineVersion: string;
    normalizerVersion: string;
    chunkerVersion: string;
    providerKey: string;
    providerVersion: string;
    modelId: string | null;
    leaseToken: string | null;
    materialStatus: string;
    extractedText: string | null;
  } | undefined;

  try {
    const [loaded] = await database
      .select({
        id: materialProcessingJobs.id,
        materialId: materialProcessingJobs.materialId,
        status: materialProcessingJobs.status,
        contentSha256: materialProcessingJobs.contentSha256,
        pipelineVersion: materialProcessingJobs.pipelineVersion,
        normalizerVersion: materialProcessingJobs.normalizerVersion,
        chunkerVersion: materialProcessingJobs.chunkerVersion,
        providerKey: materialProcessingJobs.providerKey,
        providerVersion: materialProcessingJobs.providerVersion,
        modelId: materialProcessingJobs.modelId,
        leaseToken: materialProcessingJobs.leaseToken,
        materialStatus: sourceMaterials.status,
        extractedText: sourceMaterials.extractedText,
      })
      .from(materialProcessingJobs)
      .innerJoin(sourceMaterials, eq(materialProcessingJobs.materialId, sourceMaterials.id))
      .where(eq(materialProcessingJobs.id, lease.jobId))
      .limit(1);
    job = loaded;
  } catch {
    throw new MaterialProcessingError("PERSISTENCE_ERROR");
  }

  if (!job) {
    throw new MaterialProcessingError("INVALID_MATERIAL");
  }
  if (job.status !== "running" || job.leaseToken !== lease.leaseToken) {
    throw new MaterialProcessingError("STALE_LEASE");
  }
  if (lease.providerOptions?.signal?.aborted) {
    throw new MaterialProcessingError("STALE_LEASE");
  }

  try {
    const metadata = assertProviderMetadata(provider);
    assertSupportedVersions(job, metadata);
    const prepared = prepareMaterialText(job.materialStatus, job.extractedText);
    if (prepared.fingerprint !== job.contentSha256) {
      throw new MaterialProcessingError("INVALID_MATERIAL");
    }

    let output: ProviderAnalysisOutput;
    try {
      output = await provider.analyze(
        { normalizedText: prepared.normalizedText, chunks: prepared.chunks },
        lease.providerOptions,
      );
    } catch (error) {
      if (lease.providerOptions?.signal?.aborted) {
        throw new MaterialProcessingError("STALE_LEASE");
      }
      throw new MaterialProcessingError(
        "PROVIDER_ERROR",
        error instanceof AIProviderError && error.retryable,
      );
    }

    if (lease.providerOptions?.signal?.aborted) {
      throw new MaterialProcessingError("STALE_LEASE");
    }

    const result = providerOutputForResult(output, metadata, job.pipelineVersion);
    if (lease.providerOptions?.signal?.aborted) {
      throw new MaterialProcessingError("STALE_LEASE");
    }
    await persistSuccess(database, job.id, lease.leaseToken, prepared, metadata, result);
    return result;
  } catch (error) {
    if (error instanceof MaterialProcessingError && error.code === "STALE_LEASE") {
      throw error;
    }

    const processingError =
      error instanceof MaterialProcessingError
        ? error
        : new MaterialProcessingError("PERSISTENCE_ERROR");
    if (!lease.deferFailurePersistence) {
      await persistFailure(database, job.id, lease.leaseToken, processingError);
    }
    throw processingError;
  }
}
