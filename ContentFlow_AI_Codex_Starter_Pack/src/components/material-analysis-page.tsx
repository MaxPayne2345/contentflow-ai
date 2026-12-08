"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { AnalysisEvidenceLink } from "@/components/analysis-evidence-link";
import type { AnalysisResult } from "@/lib/analysis-schema";

type Material = {
  id: string;
  title: string;
  extractedText: string | null;
};

type ApiResult<T> = T & { error?: string };
type AnalysisResponse = { analysis: AnalysisResult };
type MaterialResponse = { material: Material };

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

function EmptyAnalysisSection() {
  return <p className="analysis-empty-field">Данных для этого раздела нет.</p>;
}

export function MaterialAnalysisPage({ materialId }: { materialId: string }) {
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [material, setMaterial] = useState<Material | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetch(`/api/materials/${encodeURIComponent(materialId)}/analysis`, {
        cache: "no-store",
        signal: controller.signal,
      }).then((response) => readJson<AnalysisResponse>(response, "Не удалось загрузить результат анализа.")),
      fetch(`/api/materials/${encodeURIComponent(materialId)}`, {
        cache: "no-store",
        signal: controller.signal,
      }).then((response) => readJson<MaterialResponse>(response, "Не удалось загрузить исходный материал.")),
    ])
      .then(([analysisResponse, materialResponse]) => {
        setAnalysis(analysisResponse.analysis);
        setMaterial(materialResponse.material);
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) {
          setError(messageFromError(loadError, "Не удалось загрузить результат анализа."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [materialId]);

  if (loading) {
    return <main className="page-content material-page"><div className="projects-state" role="status">Загружаем результат…</div></main>;
  }
  if (error || !analysis || !material) {
    return (
      <main className="page-content material-page">
        <Link className="back-link" href={`/materials/${encodeURIComponent(materialId)}`}>
          <ArrowLeft size={15} aria-hidden="true" /> К материалу
        </Link>
        <div className="project-error-panel" role="alert">
          <p>{error || "Результат анализа недоступен."}</p>
        </div>
      </main>
    );
  }

  const evidenceLink = (evidence: AnalysisResult["topic"]["evidence"][number], index: number) => (
    <AnalysisEvidenceLink evidence={evidence} key={`${evidence.chunkIndex}-${evidence.start}-${evidence.end}-${index}`} materialId={materialId} />
  );
  const noEvidence = <p className="analysis-no-evidence">Подтверждающий фрагмент не указан.</p>;

  return (
    <main className="page-content material-page analysis-page">
      <Link className="back-link" href={`/materials/${encodeURIComponent(materialId)}`}>
        <ArrowLeft size={15} aria-hidden="true" /> К исходному материалу
      </Link>

      <header className="analysis-heading">
        <p className="eyebrow">РЕЗУЛЬТАТ АНАЛИЗА</p>
        <h1>{material.title}</h1>
        <p className="analysis-provider-note">
          {analysis.provider.key === "mock"
            ? "Детерминированный демонстрационный анализ. Это не настоящая AI-модель; выводы основаны только на простых правилах."
            : `Провайдер: ${analysis.provider.key}${analysis.provider.model ? ` · ${analysis.provider.model}` : ""}`}
        </p>
        <p className="analysis-version-note">
          Схема {analysis.schemaVersion} · pipeline {analysis.pipelineVersion}
        </p>
        <Link className="button-secondary analysis-source-button" href={`/materials/${encodeURIComponent(materialId)}`}>
          Исходный материал <ExternalLink size={14} aria-hidden="true" />
        </Link>
      </header>

      <section className="analysis-section analysis-summary">
        <p className="eyebrow">КРАТКО</p>
        <h2>{analysis.topic.text}</h2>
        <p className="analysis-body-text">{analysis.summary}</p>
        <div className="analysis-evidence-list">
          {analysis.topic.evidence.length ? analysis.topic.evidence.map(evidenceLink) : noEvidence}
        </div>
        <p className="analysis-language">
          Язык: {analysis.language.code ?? "не определён"}
          {analysis.language.confidence !== null && ` · уверенность ${Math.round(analysis.language.confidence * 100)}%`}
        </p>
      </section>

      <section className="analysis-section">
        <h2>Ключевые тезисы</h2>
        {analysis.keyPoints.length === 0 ? <EmptyAnalysisSection /> : (
          <ul className="analysis-result-list">
            {analysis.keyPoints.map((point, index) => (
              <li key={`${point.text}-${index}`}>
                <p>{point.text}</p>
                <div className="analysis-evidence-list">
                  {point.evidence.length ? point.evidence.map(evidenceLink) : noEvidence}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="analysis-section">
        <h2>Факты</h2>
        {analysis.facts.length === 0 ? <EmptyAnalysisSection /> : (
          <>
            <p className="analysis-disclaimer">Эти утверждения извлечены из источника и не проверялись независимо.</p>
            <ul className="analysis-result-list">
              {analysis.facts.map((fact, index) => (
                <li key={`${fact.claim}-${index}`}>
                  <p>{fact.claim}</p>
                  <div className="analysis-evidence-list">
                    {fact.evidence.length ? fact.evidence.map(evidenceLink) : noEvidence}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="analysis-section">
        <h2>Аргументы</h2>
        {analysis.arguments.length === 0 ? <EmptyAnalysisSection /> : (
          <ul className="analysis-result-list">
            {analysis.arguments.map((argument, index) => (
              <li key={`${argument.claim}-${index}`}>
                <p>{argument.claim}</p>
                {argument.premises.length > 0 && (
                  <ul className="analysis-premises">{argument.premises.map((premise, premiseIndex) => <li key={`${premise}-${premiseIndex}`}>{premise}</li>)}</ul>
                )}
                <div className="analysis-evidence-list">
                  {argument.evidence.length ? argument.evidence.map(evidenceLink) : noEvidence}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="analysis-section">
        <h2>Выводы</h2>
        {analysis.conclusions.length === 0 ? <EmptyAnalysisSection /> : (
          <ul className="analysis-result-list">
            {analysis.conclusions.map((conclusion, index) => (
              <li key={`${conclusion.text}-${index}`}>
                <p>{conclusion.text}</p>
                <div className="analysis-evidence-list">
                  {conclusion.evidence.length ? conclusion.evidence.map(evidenceLink) : noEvidence}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="analysis-section">
        <h2>Цитаты</h2>
        {analysis.quotes.length === 0 ? <EmptyAnalysisSection /> : (
          <ul className="analysis-result-list">
            {analysis.quotes.map((quote, index) => (
              <li key={`${quote.text}-${index}`}>
                <blockquote>{quote.text}</blockquote>
                {evidenceLink(quote.evidence, index)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="analysis-section">
        <h2>Термины</h2>
        {analysis.terms.length === 0 ? <EmptyAnalysisSection /> : (
          <dl className="analysis-terms">
            {analysis.terms.map((term, index) => (
              <div key={`${term.term}-${index}`}>
                <dt>{term.term}</dt>
                <dd>{term.definition ?? "Определение в источнике не указано."}</dd>
                <div className="analysis-evidence-list">
                  {term.evidence.length ? term.evidence.map(evidenceLink) : noEvidence}
                </div>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section className="analysis-section">
        <h2>Аудитория</h2>
        {analysis.audience.basis === "unknown" ? (
          <p className="analysis-empty-field">Аудитория по этому источнику не определена.</p>
        ) : (
          <>
            {analysis.audience.description && <p>{analysis.audience.description}</p>}
            <p className="analysis-disclaimer">
              Основание: {analysis.audience.basis === "explicit" ? "указано явно в тексте" : "предположение по содержанию"}
            </p>
            <div className="analysis-evidence-list">
              {analysis.audience.evidence.length ? analysis.audience.evidence.map(evidenceLink) : noEvidence}
            </div>
          </>
        )}
      </section>

      <section className="analysis-section">
        <h2>Предупреждения</h2>
        {analysis.warnings.length === 0 ? <EmptyAnalysisSection /> : (
          <ul className="analysis-warning-list">
            {analysis.warnings.map((warning, index) => (
              <li key={`${warning.code}-${index}`}>
                <strong>{warning.message} <code>{warning.code}</code></strong>
                <div className="analysis-evidence-list">
                  {warning.evidence.length ? warning.evidence.map(evidenceLink) : noEvidence}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
