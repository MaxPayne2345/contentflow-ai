import { describe, expect, it } from "vitest";
import {
  CONFLICT_NOTICE,
  FACT_VERIFICATION_NOTICE,
  MATERIAL_ACCESS_NOTICE,
  POLLING_ERROR_NOTICE,
  POLLING_NOTICE,
  PROCESSING_FAILURE_NOTICE,
  UNVERIFIED_EVIDENCE_NOTICE,
  EMPTY_ANALYSIS_SECTION,
  analysisStatusLabel,
  factVerificationNotice,
  isPollingStatus,
  materialStatusLabel,
  nextPollStep,
  userFacingMaterialError,
  userFacingRequestError,
  visibleWarningText,
  analysisUserNotes,
} from "@/lib/analysis-presentation";


describe("analysis-presentation", () => {
  describe("materialStatusLabel", () => {
    it("maps all source material statuses to Russian labels", () => {
      expect(materialStatusLabel("uploaded")).toBe("Загружен");
      expect(materialStatusLabel("processing")).toBe("Обрабатывается");
      expect(materialStatusLabel("ready")).toBe("Готов");
      expect(materialStatusLabel("failed")).toBe("Ошибка подготовки");
    });
  });

  describe("analysisStatusLabel", () => {
    it("returns correct labels for all job statuses", () => {
      expect(analysisStatusLabel("queued")).toBe("Ожидает обработки");
      expect(analysisStatusLabel("running")).toBe("Выполняется анализ");
      expect(analysisStatusLabel("succeeded")).toBe("Анализ завершён");
      expect(analysisStatusLabel("failed")).toBe("Не удалось выполнить анализ");
    });

    it("returns not-started label when job is null or undefined", () => {
      expect(analysisStatusLabel(null)).toBe("Анализ ещё не запускался");
      expect(analysisStatusLabel(undefined)).toBe("Анализ ещё не запускался");
    });
  });

  describe("isPollingStatus", () => {
    it("returns true only for queued and running", () => {
      expect(isPollingStatus("queued")).toBe(true);
      expect(isPollingStatus("running")).toBe(true);
    });

    it("returns false for terminal and absent statuses", () => {
      expect(isPollingStatus("succeeded")).toBe(false);
      expect(isPollingStatus("failed")).toBe(false);
      expect(isPollingStatus(null)).toBe(false);
      expect(isPollingStatus(undefined)).toBe(false);
    });
  });

  describe("nextPollStep", () => {
    it("stops on aborted controller", () => {
      expect(nextPollStep({ aborted: true, requestFailed: false, status: "running" })).toBe("stop");
    });

    it("stops on succeeded status and redirects to results", () => {
      expect(nextPollStep({ aborted: false, requestFailed: false, status: "succeeded" })).toBe("open-results");
    });

    it("stops on failed status", () => {
      expect(nextPollStep({ aborted: false, requestFailed: false, status: "failed" })).toBe("stop");
    });

    it("stops on null/undefined status", () => {
      expect(nextPollStep({ aborted: false, requestFailed: false, status: null })).toBe("stop");
      expect(nextPollStep({ aborted: false, requestFailed: false, status: undefined })).toBe("stop");
    });

    it("retries on request failure", () => {
      expect(nextPollStep({ aborted: false, requestFailed: true, status: "running" })).toBe("retry");
    });

    it("waits for queued and running statuses", () => {
      expect(nextPollStep({ aborted: false, requestFailed: false, status: "queued" })).toBe("wait");
      expect(nextPollStep({ aborted: false, requestFailed: false, status: "running" })).toBe("wait");
    });
  });

  describe("factVerificationNotice", () => {
    it("returns the standard notice for not_independently_verified", () => {
      expect(factVerificationNotice("not_independently_verified")).toBe(FACT_VERIFICATION_NOTICE);
    });
  });

  describe("visibleWarningText", () => {
    it("returns only the user-facing message", () => {
      const warning = { message: "Сведения не проверялись независимо." };
      expect(visibleWarningText(warning)).toBe("Сведения не проверялись независимо.");
    });
  });

  describe("analysisUserNotes", () => {
    it("returns mock note for mock provider", () => {
      expect(analysisUserNotes("mock")).toEqual([
        "Детерминированный демонстрационный анализ. Это не настоящая AI-модель; выводы основаны только на простых правилах.",
      ]);
    });

    it("returns empty array for unknown providers", () => {
      expect(analysisUserNotes("unknown")).toEqual([]);
    });
  });

  describe("userFacingMaterialError", () => {
    it("filters technical error messages", () => {
      expect(userFacingMaterialError("stack trace in node_modules")).toBe("Не удалось подготовить материал.");
      expect(userFacingMaterialError("fingerprint mismatch")).toBe("Не удалось подготовить материал.");
      expect(userFacingMaterialError("lease expired")).toBe("Не удалось подготовить материал.");
    });

    it("returns null for empty or whitespace messages", () => {
      expect(userFacingMaterialError("")).toBeNull();
      expect(userFacingMaterialError("   ")).toBeNull();
      expect(userFacingMaterialError(null)).toBeNull();
      expect(userFacingMaterialError(undefined)).toBeNull();
    });

    it("returns user-friendly messages as-is", () => {
      expect(userFacingMaterialError("Не удалось загрузить файл.")).toBe("Не удалось загрузить файл.");
    });
  });

  describe("userFacingRequestError", () => {
    it("returns material access notice for 401 and 404", () => {
      expect(userFacingRequestError(401, "any message", "fallback")).toBe(MATERIAL_ACCESS_NOTICE);
      expect(userFacingRequestError(404, "any message", "fallback")).toBe(MATERIAL_ACCESS_NOTICE);
    });

    it("returns conflict notice for 409 with technical or empty message", () => {
      expect(userFacingRequestError(409, "schema_version mismatch", "fallback")).toBe(CONFLICT_NOTICE);
      expect(userFacingRequestError(409, "", "fallback")).toBe(CONFLICT_NOTICE);
    });

    it("returns server message for 409 when it is user-friendly", () => {
      expect(userFacingRequestError(409, "Материал ещё не готов к обработке.", "fallback")).toBe("Материал ещё не готов к обработке.");
    });

    it("returns server message for non-technical messages on other statuses", () => {
      expect(userFacingRequestError(500, "Временная ошибка сервера", "fallback")).toBe("Временная ошибка сервера");
    });

    it("returns fallback for technical messages", () => {
      expect(userFacingRequestError(500, "schema_version mismatch", "fallback")).toBe("fallback");
    });
  });

  describe("constants", () => {
    it("exports expected constant values", () => {
      expect(POLLING_NOTICE).toBe("Статус обновляется автоматически каждые 3 секунды");
      expect(POLLING_ERROR_NOTICE).toBe("Не удалось проверить статус. Повторим попытку автоматически");
      expect(PROCESSING_FAILURE_NOTICE).toBe("Не удалось обработать материал. Попробуйте повторить анализ");
      expect(MATERIAL_ACCESS_NOTICE).toBe("Материал не найден или у вас нет доступа");
      expect(CONFLICT_NOTICE).toBe("Эта операция сейчас недоступна.");
      expect(UNVERIFIED_EVIDENCE_NOTICE).toBe("Цитата не совпала с указанным фрагментом исходного текста, поэтому подсветка не показана.");
      expect(EMPTY_ANALYSIS_SECTION).toBe("Данных для этого раздела нет.");
      expect(FACT_VERIFICATION_NOTICE).toBe("Извлечено из исходного материала. Независимая проверка не проводилась.");
    });
  });
});
