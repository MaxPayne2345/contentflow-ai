import type { AnalysisResult } from "@/lib/analysis-schema";

export type MaterialSourceStatus = "uploaded" | "processing" | "ready" | "failed";
export type AnalysisJobStatus = "queued" | "running" | "succeeded" | "failed";

export const POLL_INTERVAL_MS = 3_000;
export const EMPTY_ANALYSIS_SECTION = "Данных для этого раздела нет.";
export const FACT_VERIFICATION_NOTICE =
  "Извлечено из исходного материала. Независимая проверка не проводилась.";
export const POLLING_NOTICE = "Статус обновляется автоматически каждые 3 секунды";
export const POLLING_ERROR_NOTICE = "Не удалось проверить статус. Повторим попытку автоматически";
export const PROCESSING_FAILURE_NOTICE =
  "Не удалось обработать материал. Попробуйте повторить анализ";
export const MATERIAL_ACCESS_NOTICE = "Материал не найден или у вас нет доступа";
export const CONFLICT_NOTICE = "Эта операция сейчас недоступна.";
export const MOCK_ANALYSIS_NOTE =
  "Детерминированный демонстрационный анализ. Это не настоящая AI-модель; выводы основаны только на простых правилах.";
export const UNVERIFIED_EVIDENCE_NOTICE =
  "Цитата не совпала с указанным фрагментом исходного текста, поэтому подсветка не показана.";

export type PollStep = "wait" | "open-results" | "stop" | "retry";

export function materialStatusLabel(status: MaterialSourceStatus): string {
  switch (status) {
    case "uploaded":
      return "Загружен";
    case "processing":
      return "Обрабатывается";
    case "ready":
      return "Готов";
    case "failed":
      return "Ошибка подготовки";
  }
}

export function analysisStatusLabel(status: AnalysisJobStatus | null | undefined): string {
  switch (status) {
    case "queued":
      return "Ожидает обработки";
    case "running":
      return "Выполняется анализ";
    case "succeeded":
      return "Анализ завершён";
    case "failed":
      return "Не удалось выполнить анализ";
    default:
      return "Анализ ещё не запускался";
  }
}

export function isPollingStatus(status: AnalysisJobStatus | null | undefined): boolean {
  return status === "queued" || status === "running";
}

export function nextPollStep(input: {
  aborted: boolean;
  requestFailed: boolean;
  status: AnalysisJobStatus | null | undefined;
}): PollStep {
  if (input.aborted) {
    return "stop";
  }
  if (input.requestFailed) {
    return "retry";
  }
  if (input.status === "succeeded") {
    return "open-results";
  }
  if (input.status === "failed" || input.status == null) {
    return "stop";
  }
  return "wait";
}

export function factVerificationNotice(
  verification: AnalysisResult["facts"][number]["verification"],
): string {
  switch (verification) {
    case "not_independently_verified":
      return FACT_VERIFICATION_NOTICE;
  }
}

export function visibleWarningText(warning: Pick<AnalysisResult["warnings"][number], "message">): string {
  return warning.message;
}

export function analysisUserNotes(providerKey: string): string[] {
  if (providerKey === "mock") {
    return [MOCK_ANALYSIS_NOTE];
  }
  return [];
}

export function userFacingMaterialError(message: string | null | undefined): string | null {
  if (!message?.trim() || looksTechnical(message)) {
    return message?.trim() ? "Не удалось подготовить материал." : null;
  }
  return message;
}

export function userFacingRequestError(
  status: number,
  serverMessage: string | undefined,
  fallback: string,
): string {
  if (status === 401 || status === 404) {
    return MATERIAL_ACCESS_NOTICE;
  }
  if (status === 409) {
    return serverMessage && !looksTechnical(serverMessage) ? serverMessage : CONFLICT_NOTICE;
  }
  if (serverMessage && !looksTechnical(serverMessage)) {
    return serverMessage;
  }
  return fallback;
}

export async function readUserFacingJson<T>(response: Response, fallback: string): Promise<T> {
  let body: { error?: string } = {};
  try {
    body = await response.json() as { error?: string };
  } catch {
    if (!response.ok) {
      throw new Error(userFacingRequestError(response.status, undefined, fallback));
    }
    throw new Error(fallback);
  }
  if (!response.ok) {
    throw new Error(userFacingRequestError(response.status, body.error, fallback));
  }
  return body as T;
}

function looksTechnical(message: string): boolean {
  return /stack|exception|fingerprint|lease|schema_version|pipeline_version|provider_version|error_code|node_modules|\bat\s+\S+\.(?:ts|js|tsx)\b|WORKER_|PROCESSING_/i.test(message)
    || /^The [A-Z]/.test(message);
}
