"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, RotateCw, Sparkles } from "lucide-react";
import {
  createEvidenceSourceContext,
  parseAnalysisEvidenceHash,
  resolveAnalysisEvidence,
  type EvidenceResolution,
} from "@/lib/analysis-evidence";
import {
  POLL_INTERVAL_MS,
  MATERIAL_ACCESS_NOTICE,
  POLLING_ERROR_NOTICE,
  POLLING_NOTICE,
  PROCESSING_FAILURE_NOTICE,
  UNVERIFIED_EVIDENCE_NOTICE,
  analysisStatusLabel,
  isPollingStatus,
  materialStatusLabel,
  nextPollStep,
  readUserFacingJson,
  userFacingMaterialError,
} from "@/lib/analysis-presentation";

type Material = {
  id: string;
  title: string;
  originalFilename: string | null;
  sourceType: string;
  status: "uploaded" | "processing" | "ready" | "failed";
  errorMessage: string | null;
  extractedText: string | null;
  createdAt: string;
};

type JobStatus = "queued" | "running" | "succeeded" | "failed";
type ProcessingJob = {
  id: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error_code: string | null;
  error_message: string | null;
};

type MaterialResult = { material: Material };
type JobResult = { job: ProcessingJob | null };
type MutationResult = { job?: ProcessingJob; result_id?: string | null; reused?: boolean };

function messageFromError(error: unknown, fallback: string): string {
  return error instanceof Error && error.name !== "TypeError" ? error.message : fallback;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Дата неизвестна"
    : new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function MaterialDetailPage({ materialId }: { materialId: string }) {
  const router = useRouter();
  const [material, setMaterial] = useState<Material | null>(null);
  const [job, setJob] = useState<ProcessingJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [pollingError, setPollingError] = useState("");
  const [evidence, setEvidence] = useState<EvidenceResolution | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetch(`/api/materials/${encodeURIComponent(materialId)}`, {
        cache: "no-store",
        signal: controller.signal,
      }).then((response) => readUserFacingJson<MaterialResult>(response, "Не удалось загрузить материал.")),
      fetch(`/api/materials/${encodeURIComponent(materialId)}/processing`, {
        cache: "no-store",
        signal: controller.signal,
      }).then((response) => readUserFacingJson<JobResult>(response, "Не удалось загрузить статус анализа.")),
    ])
      .then(([materialResult, jobResult]) => {
        setMaterial(materialResult.material);
        setJob(jobResult.job);
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) {
          setError(messageFromError(loadError, "Не удалось загрузить исходный материал."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [materialId]);

  useEffect(() => {
    if (!material?.extractedText || typeof window === "undefined") {
      return;
    }
    const requestedEvidence = parseAnalysisEvidenceHash(window.location.hash);
    if (!requestedEvidence) {
      return;
    }

    const resolution = resolveAnalysisEvidence(
      requestedEvidence,
      createEvidenceSourceContext(material.extractedText),
    );
    window.requestAnimationFrame(() => {
      setEvidence(resolution);
      window.requestAnimationFrame(() => {
        document.getElementById("source-evidence")?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });
  }, [material]);

  const isPolling = isPollingStatus(job?.status);

  useEffect(() => {
    if (!isPolling) {
      return;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let requestFailed = false;
      let status: JobStatus | null | undefined;
      try {
        const response = await fetch(`/api/materials/${encodeURIComponent(materialId)}/processing`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await readUserFacingJson<JobResult>(response, "Не удалось обновить статус анализа.");
        status = result.job?.status ?? null;
        setJob(result.job);
        setPollingError("");
      } catch (pollError) {
        if (!controller.signal.aborted && pollError instanceof Error && pollError.message === MATERIAL_ACCESS_NOTICE) {
          setError(MATERIAL_ACCESS_NOTICE);
          status = null;
        } else if (!controller.signal.aborted) {
          requestFailed = true;
          setPollingError(POLLING_ERROR_NOTICE);
        }
      }

      const step = nextPollStep({
        aborted: controller.signal.aborted,
        requestFailed,
        status,
      });
      if (step === "open-results") {
        router.push(`/materials/${encodeURIComponent(materialId)}/analysis`);
        return;
      }
      if (step === "stop") {
        return;
      }
      if (step === "retry") {
        setPollingError(POLLING_ERROR_NOTICE);
      }
      timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };

    timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [isPolling, materialId, router]);

  const submitProcessing = useCallback(async (retry: boolean) => {
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(
        `/api/materials/${encodeURIComponent(materialId)}/processing${retry ? "/retry" : ""}`,
        { method: "POST" },
      );
      const result = await readUserFacingJson<MutationResult>(response, "Не удалось запустить анализ.");
      if (result.result_id) {
        router.push(`/materials/${encodeURIComponent(materialId)}/analysis`);
        return;
      }
      if (result.job) {
        setJob(result.job);
      } else {
        throw new Error("Сервер не вернул статус задачи.");
      }
    } catch (submitError) {
      setError(messageFromError(submitError, "Не удалось запустить анализ."));
    } finally {
      setSubmitting(false);
    }
  }, [materialId, router]);

  const canProcess = material?.status === "ready" && Boolean(material.extractedText?.trim());
  const preparationError = material ? userFacingMaterialError(material.errorMessage) : null;

  if (loading) {
    return <main className="page-content material-page"><div className="projects-state" role="status">Загружаем материал…</div></main>;
  }
  if (error && !material) {
    return (
      <main className="page-content material-page">
        <div className="project-error-panel" role="alert">
          <p>{error}</p>
          <Link className="button-secondary" href="/projects">Вернуться к проектам</Link>
        </div>
      </main>
    );
  }
  if (!material) {
    return null;
  }

  return (
    <main className="page-content material-page">
      <Link className="back-link" href="/projects"><ArrowLeft size={15} aria-hidden="true" /> К проектам</Link>
      <section className="material-detail-card">
        <p className="eyebrow">ИСХОДНЫЙ МАТЕРИАЛ</p>
        <h1>{material.title}</h1>
        <p className="material-detail-meta">
          {material.originalFilename ?? material.sourceType.toUpperCase()} · Добавлен {formatDate(material.createdAt)}
        </p>
        <div className="material-detail-statuses">
          <span className={`material-status status-${material.status}`}>{materialStatusLabel(material.status)}</span>
          <span className={`analysis-status analysis-${job?.status ?? "none"}`}>{analysisStatusLabel(job?.status)}</span>
        </div>
        {preparationError && <p className="material-error-text">{preparationError}</p>}

        {job && (
          <div className="processing-job-card" aria-live="polite">
            <div>
              <strong>{analysisStatusLabel(job.status)}</strong>
              <p>Задача создана {formatDate(job.created_at)}</p>
            </div>
            {job.status === "failed" && (
              <p className="form-error" role="alert">{PROCESSING_FAILURE_NOTICE}</p>
            )}
          </div>
        )}

        {error && <p className="form-error material-error" role="alert">{error}</p>}
        {pollingError && <p className="material-polling-note" role="status">{pollingError}</p>}

        <div className="project-actions">
          {!job && (
            <button
              className="button-primary"
              disabled={!canProcess || submitting}
              onClick={() => void submitProcessing(false)}
              type="button"
            >
              <Sparkles size={15} aria-hidden="true" />
              {submitting ? "Ставим в очередь…" : "Запустить анализ"}
            </button>
          )}
          {job?.status === "failed" && (
            <button
              className="button-primary"
              disabled={!canProcess || submitting}
              onClick={() => void submitProcessing(true)}
              type="button"
            >
              <RotateCw size={15} aria-hidden="true" />
              {submitting ? "Ставим в очередь…" : "Повторить анализ"}
            </button>
          )}
          {job?.status === "succeeded" && (
            <Link className="button-secondary" href={`/materials/${encodeURIComponent(materialId)}/analysis`}>
              Открыть результаты
            </Link>
          )}
          {isPolling && <span className="processing-live" role="status">{POLLING_NOTICE}</span>}
        </div>
        {!canProcess && (
          <p className="material-polling-note">
            {material.status !== "ready"
              ? "Запуск анализа станет доступен после подготовки материала."
              : "Для анализа нужен непустой извлечённый текст."}
          </p>
        )}
      </section>

      {evidence && (
        <section className="source-evidence-card" id="source-evidence" aria-labelledby="source-evidence-title">
          <p className="eyebrow">ФРАГМЕНТ ИЗ РЕЗУЛЬТАТА</p>
          <h2 id="source-evidence-title">Проверка фрагмента</h2>
          {evidence.verified ? (
            <pre className="source-excerpt">{evidence.before}<mark>{evidence.quote}</mark>{evidence.after}</pre>
          ) : (
            <>
              <p className="material-polling-note">{UNVERIFIED_EVIDENCE_NOTICE}</p>
              <blockquote className="unverified-evidence">{evidence.quote}</blockquote>
            </>
          )}
        </section>
      )}

      {material.extractedText ? (
        <details className="source-text-disclosure">
          <summary>Показать полный исходный текст</summary>
          <pre>{material.extractedText}</pre>
        </details>
      ) : (
        <section className="source-text-disclosure">
          <p>У материала пока нет извлечённого текста.</p>
        </section>
      )}
    </main>
  );
}
