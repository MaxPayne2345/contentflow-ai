import type { AIProvider } from "@/lib/ai-provider";
import { mockProvider } from "@/lib/mock-provider";

/**
 * Metadata extracted from a MaterialProcessingJob row.
 * Used by the Worker to resolve the correct Provider instance.
 */
export type JobProviderMetadata = {
  providerKey: string;
  providerVersion: string;
  modelId: string | null;
};

/** Typed error returned by resolveProviderByMetadata. */
export type ProviderResolutionError = {
  readonly code:
    | "PROVIDER_CONFIGURATION_MISSING"
    | "UNSUPPORTED_PROVIDER"
    | "UNSUPPORTED_PROVIDER_VERSION"
    | "UNSUPPORTED_MODEL";
};

function resolutionError(code: ProviderResolutionError["code"]): ProviderResolutionError {
  return { code };
}

/**
 * Stage 7.1 allowlist.
 *
 * | Поле          | Значение   |
 * |---------------|------------|
 * | providerKey   | `mock`     |
 * | providerVersion| `"1"`     |
 * | modelId       | `null`     |
 *
 * Любые неизвестные значения приводят к ошибке разрешения.
 */

const ALLOWED_PROVIDER_KEYS = new Set(["mock"]);

const ALLOWED_PROVIDER_VERSIONS = Object.freeze({
  mock: "1",
});

/**
 * Resolve a Provider instance strictly from Job metadata.
 *
 * - providerKey must be present and non-empty.
 * - providerKey must be in the allowlist.
 * - providerVersion must match the allowlisted version for the key.
 * - modelId must be null (or match the allowlisted model).
 *
 * No implicit fallback to Mock Provider.
 */
export function resolveProviderByMetadata(
  metadata: JobProviderMetadata,
): AIProvider {
  const { providerKey, providerVersion, modelId } = metadata;

  // 1. Check providerKey presence
  if (!providerKey || providerKey.trim() === "") {
    throw resolutionError("PROVIDER_CONFIGURATION_MISSING");
  }

  // 2. Check providerKey allowlist
  if (!ALLOWED_PROVIDER_KEYS.has(providerKey)) {
    throw resolutionError("UNSUPPORTED_PROVIDER");
  }

  // 3. Check providerVersion
  const expectedVersion = ALLOWED_PROVIDER_VERSIONS[providerKey as keyof typeof ALLOWED_PROVIDER_VERSIONS];
  if (expectedVersion !== undefined && providerVersion !== expectedVersion) {
    throw resolutionError("UNSUPPORTED_PROVIDER_VERSION");
  }

  // 4. Check modelId (Stage 7.1: only null is allowed for mock)
  if (modelId !== null && modelId.trim() !== "") {
    throw resolutionError("UNSUPPORTED_MODEL");
  }

  // 5. Return the explicitly resolved provider
  return mockProvider;
}
