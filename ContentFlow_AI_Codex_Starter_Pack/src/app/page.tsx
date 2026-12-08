import Link from "next/link";
import { ArrowUpRight, FilePlus2, FileText, LogOut, Sparkles } from "lucide-react";
import { DashboardNav } from "@/components/dashboard-nav";
import { DatabaseStatus } from "@/components/database-status";
import { requireAuthenticatedUser } from "@/lib/session";

export default async function DashboardPage() {
  const user = await requireAuthenticatedUser();

  return (
    <div className="app-shell">
      <DashboardNav />

      <main className="main-panel" id="overview">
        <header className="topbar">
          <div className="breadcrumb">Рабочее пространство <span>/</span> Обзор</div>
          <div className="topbar-actions">
            <DatabaseStatus />
            <span className="topbar-user" title={user.name}>{user.name}</span>
            <Link className="sign-out-link" href="/sign-out" aria-label="Выйти из аккаунта">
              <LogOut size={16} aria-hidden="true" />
              <span>Выйти</span>
            </Link>
          </div>
        </header>

        <div className="page-content">
          <section className="welcome-row" aria-labelledby="page-title">
            <div>
              <p className="eyebrow">ВАШ КОНТЕНТНЫЙ ЦИКЛ</p>
              <h1 id="page-title">Добро пожаловать в ContentFlow</h1>
              <p className="welcome-copy">Соберите идеи, подготовьте материалы и превратите их в контент для площадок.</p>
            </div>
            <div className="welcome-stamp" aria-hidden="true">
              <Sparkles size={20} strokeWidth={1.7} />
              <span>От материала<br />к публикации</span>
            </div>
          </section>

          <section className="setup-banner" aria-label="Состояние рабочего пространства">
            <div className="banner-icon"><FilePlus2 size={22} strokeWidth={1.7} aria-hidden="true" /></div>
            <div className="banner-copy">
              <h2>Рабочее пространство готово к настройке</h2>
              <p>Пока здесь нет проектов. Следующим шагом подключим создание проектов и загрузку исходных материалов.</p>
            </div>
            <span className="stage-tag">ЭТАП 1</span>
          </section>

          <section className="section-block" id="projects" aria-labelledby="projects-title">
            <div className="section-heading">
              <div>
                <p className="eyebrow">НАЧНИТЕ С ИСХОДНИКА</p>
                <h2 id="projects-title">Ваши проекты</h2>
              </div>
              <span className="section-count">0 проектов</span>
            </div>

            <div className="empty-projects">
              <div className="empty-illustration" aria-hidden="true">
                <FileText size={28} strokeWidth={1.5} />
                <span className="empty-spark">✳</span>
              </div>
              <h3>Здесь появятся ваши проекты</h3>
              <p>Создайте проект, чтобы хранить исходный материал и подготовленные черновики вместе.</p>
              <span className="coming-action">Создание проектов — следующий этап <ArrowUpRight size={15} aria-hidden="true" /></span>
            </div>
          </section>

          <section className="lower-grid" aria-label="Состояние разделов">
            <article className="quiet-panel" id="history">
              <div className="panel-topline"><span className="panel-index">01</span><span className="panel-label">ИСТОРИЯ</span></div>
              <h2>Генераций пока нет</h2>
              <p>История обработок будет доступна после подключения генерации.</p>
            </article>
            <article className="quiet-panel usage-panel" id="usage">
              <div className="panel-topline"><span className="panel-index">02</span><span className="panel-label">ЛИМИТЫ</span></div>
              <h2>Учёт ещё не включён</h2>
              <p>Здесь появятся лимиты и расход после настройки правил использования.</p>
            </article>
          </section>

          <footer className="page-footer" id="help">
            <span>ContentFlow AI</span>
            <span>Пользовательские материалы не отправляются внешним AI-сервисам.</span>
          </footer>
        </div>
      </main>
    </div>
  );
}