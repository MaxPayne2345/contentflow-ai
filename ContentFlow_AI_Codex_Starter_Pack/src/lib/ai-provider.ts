import type { AnalysisResult } from "@/lib/analysis-schema";
import type { TextChunk } from "@/lib/text-chunker";

export type ProviderAnalysisInput = {
  normalizedText: string;
  chunks: readonly TextChunk[];
};

export type ProviderAnalysisOutput = Omit<
  AnalysisResult,
  "schemaVersion" | "pipelineVersion" | "provider"
>;

export type ProviderMode = "deterministic_mock" | "model";

export type ProviderMetadata = {
  key: string;
  model: string | null;
  mode: ProviderMode;
  version: string;
};

export type ProviderOptions = {
  signal?: AbortSignal;
};

export type ProviderErrorCode =
  | "unavailable"
  | "invalid_input"
  | "provider_failure";

export class AIProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly retryable: boolean;

  constructor(code: ProviderErrorCode, retryable = false) {
    super("AI provider operation failed.");
    this.name = "AIProviderError";
    this.code = code;
    this.retryable = retryable;
  }
}

export interface AIProvider {
  readonly metadata: Readonly<ProviderMetadata>;
  analyze(
    input: ProviderAnalysisInput,
    options?: ProviderOptions,
  ): Promise<ProviderAnalysisOutput>;
}
