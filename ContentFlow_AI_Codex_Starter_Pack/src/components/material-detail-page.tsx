"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, RotateCw, Sparkles } from "lucide-react";
import {
  createEvidenceSourceContext,
  resolveAnalysisEvidence,
  type EvidenceResolution,
} from "@/lib/analysis-evidence";
import type { AnalysisEvidence } from "@/lib/analysis-schema";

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

type ApiResult<T> = T & { error?: string };
type MaterialResult = { material: Material };
type JobResult = { job: ProcessingJob | null };
type MutationResult = { job?: ProcessingJob; result_id?: string | null; reused?: boolean };

function messageFromError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json() as ApiResult<T>;
  if (!response.ok) {
    throw new Error(body.error ?? fallback);
  }
  return body;
}

function jobStatusName(status: JobStatus): string {
  switch (status) {
    case "queued":
      return "В очереди";
    case "running":
      return "Идёт обработка";
    case "succeeded":
      return "Анализ завершён";
    case "failed":
      return "Ошибка обработки";
  }
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Дата неизвестна"
    : new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function evidenceFromHash(hash: string, normalizedText: string): AnalysisEvidence | undefined {
  const match = /^#evidence-(\d+)-(\d+)-(\d+)$/.exec(hash);
  if (!match) {
    return undefined;
  }
  const chunkIndex = Number(match[1]);
  const start = Number(match[2]);
  const end = Number(match[3]);
  const quote = normalizedText.slice(start, end);
  if (!quote.trim()) {
    return undefined;
  }
  return { chunkIndex, start, end, quote };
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
      }).then((response) => readJson<MaterialResult>(response, "Не удалось загрузить материал.")),
      fetch(`/api/materials/${encodeURIComponent(materialId)}/processing`, {
        cache: "no-store",
        signal: controller.signal,
      }).then((response) => readJson<JobResult>(response, "Не удалось загрузить статус анализа.")),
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
    const requestedEvidence = evidenceFromHash(
      window.location.hash,
      createEvidenceSourceContext(material.extractedText).normalizedText,
    );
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

  const isProcessing = job?.status === "queued" || job?.status === "running";

  useEffect(() => {
    if (!isProcessing) {
      return;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`/api/materials/${encodeURIComponent(materialId)}/processing`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await readJson<JobResult>(response, "Не удалось обновить статус анализа.");
        setJob(result.job);
        setPollingError("");
        if (result.job?.status === "succeeded") {
          router.push(`/materials/${encodeURIComponent(materialId)}/analysis`);
          return;
        }
        if (result.job?.status === "failed") {
          return;
        }
      } catch (pollError) {
        if (!controller.signal.aborted) {
          setPollingError(messageFromError(pollError, "Не удалось обновить статус анализа."));
        }
      }

      if (!controller.signal.aborted) {
        timer = setTimeout(() => void poll(), 3_000);
      }
    };

    timer = setTimeout(() => void poll(), 3_000);
    return () => {
      controller.abort();
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [isProcessing, materialId, router]);

  const submitProcessing = useCallback(async (retry: boolean) => {
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(
        `/api/materials/${encodeURIComponent(materialId)}/processing${retry ? "/retry" : ""}`,
        { method: "POST" },
      );
      const result = await readJson<MutationResult>(response, "Не удалось запустить анализ.");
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
          <span className={`material-status status-${material.status}`}>
            {material.status === "ready" ? "Материал готов" : material.status === "failed" ? "Ошибка источника" : "Материал обрабатывается"}
          </span>
          {job && <span className={`analysis-status analysis-${job.status}`}>{jobStatusName(job.status)}</span>}
        </div>
        {material.errorMessage && <p className="material-error-text">{material.errorMessage}</p>}

        {job && (
          <div className="processing-job-card" aria-live="polite">
            <div>
              <strong>{jobStatusName(job.status)}</strong>
              <p>Попытка {job.attempts} из {job.max_attempts} · создана {formatDate(job.created_at)}</p>
            </div>
            {job.status === "failed" && job.error_message && (
              <p className="form-error" role="alert">{job.error_message}</p>
            )}
          </div>
        )}

        {error && <p className="form-error material-error" role="alert">{error}</p>}
        {pollingError && <p className="material-polling-note" role="status">{pollingError} Повторим проверку автоматически.</p>}

        <div className="project-actions">
          {!job ? (
            <button
              className="button-primary"
              disabled={!canProcess || submitting}
              onClick={() => void submitProcessing(false)}
              type="button"
            >
              <Sparkles size={15} aria-hidden="true" />
              {submitting ? "Ставим в очередь…" : "Запустить анализ"}
            </button>
          ) : job.status === "failed" ? (
            <button
              className="button-primary"
              disabled={!canProcess || submitting || job.attempts >= job.max_attempts}
              onClick={() => void submitProcessing(true)}
              type="button"
            >
              <RotateCw size={15} aria-hidden="true" />
              {submitting ? "Ставим в очередь…" : "Повторить анализ"}
            </button>
          ) : (
            <span className="processing-live" role="status">Статус обновляется автоматически каждые 3 секунды</span>
          )}
          {job?.status === "succeeded" && (
            <Link className="button-secondary" href={`/materials/${encodeURIComponent(materialId)}/analysis`}>
              Открыть результат
            </Link>
          )}
        </div>
        {job?.status === "failed" && job.attempts >= job.max_attempts && (
          <p className="material-polling-note">Достигнут лимит попыток. Повторный запуск недоступен.</p>
        )}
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
              <p className="material-polling-note">
                Точное положение в исходном тексте подтвердить не удалось; фрагмент показан без подсветки.
              </p>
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
