"use client";

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import Link from "next/link";
import { ArrowUpRight, FileText, Paperclip, Trash2, Upload } from "lucide-react";

type MaterialType = "text" | "txt" | "docx" | "pdf";
type MaterialStatus = "uploaded" | "processing" | "ready" | "failed";
type AnalysisJobStatus = "queued" | "running" | "succeeded" | "failed";

type SourceMaterialRecord = {
  id: string;
  title: string;
  sourceType: MaterialType;
  originalFilename: string | null;
  fileSizeBytes: number;
  mimeType: string;
  status: MaterialStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  processingStatus?: AnalysisJobStatus | null;
  extractedText?: string | null;
};

type MaterialsResponse = { materials: SourceMaterialRecord[]; error?: string };
type MaterialResponse = { material: SourceMaterialRecord; error?: string };

function messageFromError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function fileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} Б`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} КиБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МиБ`;
}

function formatName(sourceType: MaterialType): string {
  return sourceType === "text" ? "Текст" : sourceType.toUpperCase();
}

function statusName(status: MaterialStatus): string {
  switch (status) {
    case "uploaded":
      return "Загружен";
    case "processing":
      return "Обрабатывается";
    case "ready":
      return "Готов";
    case "failed":
      return "Ошибка";
  }
}

function analysisStatusName(status: AnalysisJobStatus | null | undefined): string {
  switch (status) {
    case "queued":
      return "В очереди";
    case "running":
      return "Анализируется";
    case "succeeded":
      return "Анализ завершён";
    case "failed":
      return "Ошибка анализа";
    default:
      return "Анализ не запускался";
  }
}

export function SourceMaterialsPanel({ projectId }: { projectId: string }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [materials, setMaterials] = useState<SourceMaterialRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [fileTitle, setFileTitle] = useState("");
  const [textTitle, setTextTitle] = useState("");
  const [text, setText] = useState("");
  const [savingText, setSavingText] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch(`/api/projects/${encodeURIComponent(projectId)}/materials`, { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as MaterialsResponse;
        if (!response.ok) {
          throw new Error(result.error ?? "Не удалось загрузить исходные материалы.");
        }
        return result.materials;
      })
      .then((loadedMaterials) => {
        if (active) {
          setMaterials(loadedMaterials);
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(messageFromError(loadError, "Не удалось загрузить исходные материалы."));
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [projectId]);

  async function responseError(response: Response, fallback: string): Promise<Error> {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    return new Error(body?.error ?? fallback);
  }

  async function uploadFile(file: File) {
    setError("");
    if (file.size === 0) {
      setError("Выбранный файл пуст.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError("Размер файла не должен превышать 20 MiB.");
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.set("file", file);
      if (fileTitle.trim()) {
        formData.set("title", fileTitle.trim());
      }

      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/materials`, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) {
        throw await responseError(response, "Не удалось загрузить файл.");
      }
      const result = (await response.json()) as MaterialResponse;
      setMaterials((current) => [{ ...result.material, processingStatus: null }, ...current]);
      setFileTitle("");
      if (fileInput.current) {
        fileInput.current.value = "";
      }
    } catch (uploadError) {
      setError(messageFromError(uploadError, "Не удалось загрузить файл."));
    } finally {
      setUploading(false);
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (file) {
      void uploadFile(file);
    }
  }

  function onDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length !== 1) {
      setError("Перетащите один файл за раз.");
      return;
    }
    void uploadFile(files[0]);
  }

  async function addText(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSavingText(true);

    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/materials`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: textTitle, text }),
      });
      if (!response.ok) {
        throw await responseError(response, "Не удалось сохранить текст.");
      }
      const result = (await response.json()) as MaterialResponse;
      setMaterials((current) => [{ ...result.material, processingStatus: null }, ...current]);
      setTextTitle("");
      setText("");
    } catch (saveError) {
      setError(messageFromError(saveError, "Не удалось сохранить текст."));
    } finally {
      setSavingText(false);
    }
  }

  async function showPreview(materialId: string) {
    if (previewId === materialId) {
      setPreviewId(null);
      setPreviewText("");
      setPreviewError("");
      return;
    }

    setPreviewId(materialId);
    setPreviewText("");
    setPreviewError("");
    setLoadingPreview(true);
    try {
      const response = await fetch(`/api/materials/${encodeURIComponent(materialId)}`, { cache: "no-store" });
      if (!response.ok) {
        throw await responseError(response, "Не удалось загрузить текст материала.");
      }
      const result = (await response.json()) as MaterialResponse;
      setPreviewText(result.material.extractedText ?? "");
    } catch (previewLoadError) {
      setPreviewError(messageFromError(previewLoadError, "Не удалось загрузить текст материала."));
    } finally {
      setLoadingPreview(false);
    }
  }

  async function deleteMaterial() {
    if (!confirmDeleteId) {
      return;
    }

    setDeleting(true);
    setError("");
    try {
      const response = await fetch(`/api/materials/${encodeURIComponent(confirmDeleteId)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        throw await responseError(response, "Не удалось удалить материал.");
      }
      setMaterials((current) => current.filter((material) => material.id !== confirmDeleteId));
      if (previewId === confirmDeleteId) {
        setPreviewId(null);
        setPreviewText("");
      }
      setConfirmDeleteId(null);
    } catch (deleteError) {
      setError(messageFromError(deleteError, "Не удалось удалить материал."));
      setConfirmDeleteId(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="materials-panel" aria-labelledby="materials-title">
      <div className="materials-heading">
        <div>
          <p className="eyebrow">ИСХОДНИКИ ПРОЕКТА</p>
          <h2 id="materials-title">Исходные материалы</h2>
        </div>
        <span className="section-count">{materials.length} материалов</span>
      </div>

      <div className="materials-inputs">
        <div className="material-upload">
          <h3>Загрузить файл</h3>
          <label
            className={`material-dropzone${dragging ? " is-dragging" : ""}`}
            onDragEnter={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(event) => {
              event.preventDefault();
              setDragging(false);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
          >
            <input
              ref={fileInput}
              accept=".txt,.docx,.pdf,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              aria-label="Выбрать файл TXT, DOCX или PDF"
              disabled={uploading}
              onChange={onFileChange}
              type="file"
            />
            <span className="dropzone-icon"><Upload size={20} aria-hidden="true" /></span>
            <span className="dropzone-main">{uploading ? "Загружаем и обрабатываем…" : "Перетащите файл или выберите его"}</span>
            <span className="dropzone-hint">TXT, DOCX или PDF до 20 MiB</span>
          </label>
          <label className="form-field material-title-field">
            <span>Название файла <span className="field-optional">(необязательно)</span></span>
            <input
              maxLength={200}
              onChange={(event) => setFileTitle(event.target.value)}
              placeholder="По умолчанию — имя файла"
              value={fileTitle}
            />
          </label>
        </div>

        <form className="material-text-form" onSubmit={addText}>
          <h3>Вставить текст</h3>
          <label className="form-field">
            <span>Название</span>
            <input
              maxLength={200}
              onChange={(event) => setTextTitle(event.target.value)}
              required
              value={textTitle}
            />
          </label>
          <label className="form-field">
            <span>Текст материала</span>
            <textarea
              maxLength={1_000_000}
              onChange={(event) => setText(event.target.value)}
              required
              rows={5}
              value={text}
            />
          </label>
          <button className="button-primary" disabled={savingText} type="submit">
            {savingText ? "Сохраняем…" : "Добавить текст"}
          </button>
        </form>
      </div>

      {error && <p className="form-error material-error" role="alert">{error}</p>}

      <div className="materials-list-heading">
        <h3>Добавленные материалы</h3>
      </div>
      {loading ? (
        <div className="projects-state" role="status">Загружаем материалы…</div>
      ) : materials.length === 0 ? (
        <div className="materials-empty">
          <FileText size={20} aria-hidden="true" />
          <span>Пока нет исходных материалов.</span>
        </div>
      ) : (
        <div className="materials-list">
          {materials.map((material) => (
            <article className="material-card" key={material.id}>
              <div className="material-card-main">
                <span className="material-file-icon" aria-hidden="true"><Paperclip size={17} /></span>
                <div className="material-card-copy">
                  <h4>{material.title}</h4>
                  <p>
                    {formatName(material.sourceType)} · {fileSize(material.fileSizeBytes)}
                    {material.originalFilename ? ` · ${material.originalFilename}` : ""}
                  </p>
                  <p className="material-added-date">
                    Добавлен {new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" }).format(new Date(material.createdAt))}
                  </p>
                </div>
                <div className="material-statuses">
                  <span className={`material-status status-${material.status}`}>{statusName(material.status)}</span>
                  <span className={`analysis-status analysis-${material.processingStatus ?? "none"}`}>
                    {analysisStatusName(material.processingStatus)}
                  </span>
                </div>
              </div>
              {material.errorMessage && <p className="material-error-text">{material.errorMessage}</p>}
              <div className="material-actions">
                <Link className="text-button" href={`/materials/${encodeURIComponent(material.id)}`}>
                  Открыть материал <ArrowUpRight size={13} aria-hidden="true" />
                </Link>
                <button className="text-button" onClick={() => void showPreview(material.id)} type="button">
                  {previewId === material.id ? "Скрыть текст" : "Просмотр текста"}
                </button>
                {material.originalFilename && (
                  <a
                    className="text-button"
                    href={`/api/materials/${encodeURIComponent(material.id)}/download`}
                  >
                    Скачать оригинал
                  </a>
                )}
                <button className="text-button text-button-danger" onClick={() => setConfirmDeleteId(material.id)} type="button">
                  <Trash2 size={14} aria-hidden="true" /> Удалить
                </button>
              </div>
              {previewId === material.id && (
                <div className="material-preview">
                  {loadingPreview ? (
                    <p role="status">Загружаем текст…</p>
                  ) : previewError ? (
                    <p className="form-error" role="alert">{previewError}</p>
                  ) : previewText ? (
                    <pre>{previewText}</pre>
                  ) : (
                    <p>{material.status === "failed" ? "Текст не удалось извлечь." : "Текст отсутствует."}</p>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {confirmDeleteId && (
        <div className="confirm-delete" role="alertdialog" aria-labelledby="delete-material-title">
          <h2 id="delete-material-title">Удалить исходный материал?</h2>
          <p>Материал и его приватный файл будут удалены.</p>
          <div className="project-actions">
            <button className="button-danger" disabled={deleting} onClick={() => void deleteMaterial()} type="button">
              {deleting ? "Удаляем…" : "Да, удалить"}
            </button>
            <button className="button-secondary" disabled={deleting} onClick={() => setConfirmDeleteId(null)} type="button">
              Отмена
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
