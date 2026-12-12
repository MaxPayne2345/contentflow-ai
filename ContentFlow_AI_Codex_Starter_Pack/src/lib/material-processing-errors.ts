export type MaterialProcessingErrorCode =
  | "INVALID_MATERIAL"
  | "EMPTY_CONTENT"
  | "NORMALIZATION_ERROR"
  | "PROVIDER_ERROR"
  | "INVALID_PROVIDER_OUTPUT"
  | "PERSISTENCE_ERROR"
  | "ACTIVE_JOB_EXISTS"
  | "STALE_LEASE"
  | "UNSUPPORTED_VERSION"
  | "ATTEMPTS_EXHAUSTED"
  | "WORKER_FAILURE"
  | "PROVIDER_CONFIGURATION_MISSING"
  | "UNSUPPORTED_PROVIDER"
  | "UNSUPPORTED_PROVIDER_VERSION"
  | "UNSUPPORTED_MODEL";

const SAFE_ERROR_MESSAGES: Record<MaterialProcessingErrorCode, string> = {
  INVALID_MATERIAL: "The material is not available for processing.",
  EMPTY_CONTENT: "The material contains no text after normalization.",
  NORMALIZATION_ERROR: "The material text could not be normalized or chunked.",
  PROVIDER_ERROR: "The configured provider could not analyze the material.",
  INVALID_PROVIDER_OUTPUT: "The provider returned an invalid analysis result.",
  PERSISTENCE_ERROR: "The processing result could not be saved.",
  ACTIVE_JOB_EXISTS: "An active processing job already exists for this material.",
  STALE_LEASE: "The processing lease is no longer current.",
  UNSUPPORTED_VERSION: "The job references a processing version that is unavailable.",
  ATTEMPTS_EXHAUSTED: "The processing job exhausted its allowed attempts.",
  WORKER_FAILURE: "The processing worker could not complete the job.",
  PROVIDER_CONFIGURATION_MISSING: "The provider configuration is missing.",
  UNSUPPORTED_PROVIDER: "The provider is not supported.",
  UNSUPPORTED_PROVIDER_VERSION: "The provider version is not supported.",
  UNSUPPORTED_MODEL: "The model is not supported.",
};

export class MaterialProcessingError extends Error {
  readonly code: MaterialProcessingErrorCode;
  readonly retryable: boolean;

  constructor(code: MaterialProcessingErrorCode, retryable = false) {
    super(SAFE_ERROR_MESSAGES[code]);
    this.name = "MaterialProcessingError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function getSafeProcessingError(code: string | null): {
  code: string | null;
  message: string | null;
} {
  if (!code) {
    return { code: null, message: null };
  }
  if (Object.prototype.hasOwnProperty.call(SAFE_ERROR_MESSAGES, code)) {
    const safeCode = code as MaterialProcessingErrorCode;
    return { code: safeCode, message: SAFE_ERROR_MESSAGES[safeCode] };
  }
  return { code: "PROCESSING_FAILED", message: "Processing failed." };
}
