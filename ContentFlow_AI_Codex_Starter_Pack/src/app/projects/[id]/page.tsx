import Link from "next/link";
import { LogOut } from "lucide-react";
import { DashboardNav } from "@/components/dashboard-nav";
import { DatabaseStatus } from "@/components/database-status";
import { ProjectDetail } from "@/components/projects-workspace";
import { requireAuthenticatedUser } from "@/lib/session";

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [user, { id }] = await Promise.all([requireAuthenticatedUser(), params]);

  return (
    <div className="app-shell">
      <DashboardNav activeHref="/projects" />
      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb">
            <Link href="/projects">Рабочее пространство</Link> <span>/</span> Проект
          </div>
          <div className="topbar-actions">
            <DatabaseStatus />
            <span className="topbar-user" title={user.name}>{user.name}</span>
            <Link className="sign-out-link" href="/sign-out" aria-label="Выйти из аккаунта">
              <LogOut size={16} aria-hidden="true" />
              <span>Выйти</span>
            </Link>
          </div>
        </header>
        <ProjectDetail key={id} projectId={id} />
      </main>
    </div>
  );
}
