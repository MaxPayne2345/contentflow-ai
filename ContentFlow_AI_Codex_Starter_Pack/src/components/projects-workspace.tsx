"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowUpRight, FileText, Plus } from "lucide-react";
import { SourceMaterialsPanel } from "@/components/source-materials-panel";

type ProjectRecord = {
  id: string;
  title: string;
  description: string | null;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
};

type ProjectResponse = { project: ProjectRecord; error?: string };
type ProjectsResponse = { projects: ProjectRecord[]; error?: string };

function messageFromError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function ProjectsList() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  useEffect(() => {
    let active = true;
    void fetch("/api/projects", { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as ProjectsResponse;
        if (!response.ok) {
          throw new Error(result.error ?? "Не удалось загрузить проекты.");
        }
        return result.projects;
      })
      .then((projectList) => {
        if (active) {
          setProjects(projectList);
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(messageFromError(loadError, "Не удалось загрузить проекты."));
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
  }, []);

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");

    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description }),
      });
      const result = (await response.json()) as ProjectResponse;
      if (!response.ok) {
        throw new Error(result.error ?? "Не удалось создать проект.");
      }

      setProjects((current) => [result.project, ...current]);
      setTitle("");
      setDescription("");
      setFormOpen(false);
      router.refresh();
    } catch (saveError) {
      setError(messageFromError(saveError, "Не удалось создать проект."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-content projects-content">
      <section className="projects-heading" aria-labelledby="projects-title">
        <div>
          <p className="eyebrow">ВАШ КОНТЕНТНЫЙ ЦИКЛ</p>
          <h1 id="projects-title">Ваши проекты</h1>
          <p className="welcome-copy">Храните исходные материалы и подготовленные черновики вместе.</p>
        </div>
        <button className="button-primary" onClick={() => setFormOpen((open) => !open)} type="button">
          <Plus size={16} aria-hidden="true" />
          {formOpen ? "Закрыть форму" : "Создать проект"}
        </button>
      </section>

      {formOpen && (
        <form className="project-form" onSubmit={createProject}>
          <h2>Новый проект</h2>
          <label className="form-field">
            <span>Название</span>
            <input
              autoFocus
              maxLength={120}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Например, Летняя кампания"
              required
              value={title}
            />
          </label>
          <label className="form-field">
            <span>Описание <span className="field-optional">(необязательно)</span></span>
            <textarea
              maxLength={5000}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Кратко опишите цель проекта"
              rows={4}
              value={description}
            />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="project-actions">
            <button className="button-primary" disabled={saving} type="submit">
              {saving ? "Сохраняем…" : "Сохранить проект"}
            </button>
            <button className="button-secondary" disabled={saving} onClick={() => setFormOpen(false)} type="button">
              Отмена
            </button>
          </div>
        </form>
      )}

      {!formOpen && error && <p className="form-error project-error" role="alert">{error}</p>}

      {loading ? (
        <div className="projects-state" role="status">Загружаем проекты…</div>
      ) : projects.length === 0 ? (
        <div className="empty-projects">
          <div className="empty-illustration" aria-hidden="true"><FileText size={28} strokeWidth={1.5} /></div>
          <h2>Здесь появятся ваши проекты</h2>
          <p>Создайте первый проект, чтобы собрать идеи и материалы в одном месте.</p>
          {!formOpen && (
            <button className="button-primary" onClick={() => setFormOpen(true)} type="button">
              <Plus size={16} aria-hidden="true" />
              Создать проект
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="section-heading projects-list-heading">
            <h2>Все проекты</h2>
            <span className="section-count">{projects.length} проектов</span>
          </div>
          <div className="project-list">
            {projects.map((project) => (
              <Link className="project-card" href={`/projects/${project.id}`} key={project.id}>
                <span className="project-card-icon" aria-hidden="true"><FileText size={19} /></span>
                <span className="project-card-copy">
                  <span className="project-card-title">{project.title}</span>
                  <span className="project-card-description">
                    {project.description || "Описание не добавлено"}
                  </span>
                </span>
                <ArrowUpRight className="project-card-arrow" size={17} aria-hidden="true" />
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function ProjectDetail({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  useEffect(() => {
    let active = true;
    void fetch(`/api/projects/${encodeURIComponent(projectId)}`, { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as ProjectResponse;
        if (!response.ok) {
          throw new Error(result.error ?? "Не удалось загрузить проект.");
        }
        return result.project;
      })
      .then((loadedProject) => {
        if (active) {
          setProject(loadedProject);
          setTitle(loadedProject.title);
          setDescription(loadedProject.description ?? "");
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(messageFromError(loadError, "Не удалось загрузить проект."));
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

  async function updateProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");

    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, description: description || null }),
      });
      const result = (await response.json()) as ProjectResponse;
      if (!response.ok) {
        throw new Error(result.error ?? "Не удалось сохранить изменения.");
      }
      setProject(result.project);
      setTitle(result.project.title);
      setDescription(result.project.description ?? "");
      setEditing(false);
      router.refresh();
    } catch (saveError) {
      setError(messageFromError(saveError, "Не удалось сохранить изменения."));
    } finally {
      setSaving(false);
    }
  }

  async function deleteProject() {
    setSaving(true);
    setError("");

    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(result.error ?? "Не удалось удалить проект.");
      }
      router.push("/projects");
      router.refresh();
    } catch (deleteError) {
      setError(messageFromError(deleteError, "Не удалось удалить проект."));
      setConfirmingDelete(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-content projects-content">
      <Link className="back-link" href="/projects"><ArrowLeft size={15} aria-hidden="true" /> Все проекты</Link>
      {loading ? (
        <div className="projects-state" role="status">Загружаем проект…</div>
      ) : error && !project ? (
        <div className="project-error-panel">
          <p className="form-error" role="alert">{error}</p>
          <Link className="button-secondary" href="/projects">Вернуться к проектам</Link>
        </div>
      ) : project ? (
        <>
          <article className="project-detail">
            {editing ? (
              <form className="project-form" onSubmit={updateProject}>
                <h1>Редактирование проекта</h1>
                <label className="form-field">
                  <span>Название</span>
                  <input maxLength={120} onChange={(event) => setTitle(event.target.value)} required value={title} />
                </label>
                <label className="form-field">
                  <span>Описание <span className="field-optional">(необязательно)</span></span>
                  <textarea maxLength={5000} onChange={(event) => setDescription(event.target.value)} rows={5} value={description} />
                </label>
                {error && <p className="form-error" role="alert">{error}</p>}
                <div className="project-actions">
                  <button className="button-primary" disabled={saving} type="submit">
                    {saving ? "Сохраняем…" : "Сохранить изменения"}
                  </button>
                  <button
                    className="button-secondary"
                    disabled={saving}
                    onClick={() => {
                      setTitle(project.title);
                      setDescription(project.description ?? "");
                      setEditing(false);
                      setError("");
                    }}
                    type="button"
                  >
                    Отмена
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p className="eyebrow">ПРОЕКТ</p>
                <h1>{project.title}</h1>
                <p className="project-detail-description">
                  {project.description || "Описание не добавлено."}
                </p>
                <p className="project-created">
                  Создан {new Intl.DateTimeFormat("ru-RU", { dateStyle: "long" }).format(new Date(project.createdAt))}
                </p>
                {error && <p className="form-error" role="alert">{error}</p>}
                <div className="project-actions">
                  <button className="button-primary" onClick={() => setEditing(true)} type="button">Редактировать</button>
                  <button className="button-danger" onClick={() => setConfirmingDelete(true)} type="button">Удалить</button>
                </div>
              </>
            )}
          </article>
          <SourceMaterialsPanel projectId={project.id} />
        </>
      ) : null}

      {confirmingDelete && (
        <div className="confirm-delete" role="alertdialog" aria-labelledby="delete-title" aria-describedby="delete-description">
          <h2 id="delete-title">Удалить проект?</h2>
          <p id="delete-description">Проект будет удалён без возможности восстановления.</p>
          <div className="project-actions">
            <button className="button-danger" disabled={saving} onClick={() => void deleteProject()} type="button">
              {saving ? "Удаляем…" : "Да, удалить"}
            </button>
            <button className="button-secondary" disabled={saving} onClick={() => setConfirmingDelete(false)} type="button">
              Отмена
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
