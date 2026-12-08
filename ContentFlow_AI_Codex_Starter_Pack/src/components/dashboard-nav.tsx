import Link from "next/link";
import { CircleHelp, Clock3, FolderKanban, Gauge, LayoutDashboard } from "lucide-react";

const navigation = [
  { href: "/#overview", label: "Обзор", icon: LayoutDashboard },
  { href: "/projects", label: "Проекты", icon: FolderKanban },
  { href: "/#history", label: "История", icon: Clock3 },
  { href: "/#usage", label: "Лимиты", icon: Gauge },
];

export function DashboardNav({ activeHref = "/" }: { activeHref?: string }) {
  return (
    <aside className="sidebar" aria-label="Основная навигация">
      <Link className="brand" href="/" aria-label="ContentFlow AI, главная">
        <span className="brand-mark" aria-hidden="true">cf</span>
        <span className="brand-name">contentflow<span>ai</span></span>
      </Link>

      <div className="workspace-label">РАБОЧЕЕ ПРОСТРАНСТВО</div>
      <nav className="nav-list">
        {navigation.map(({ href, label, icon: Icon }) => (
          <Link className={`nav-link${href === (activeHref === "/" ? "/#overview" : activeHref) ? " active" : ""}`} href={href} key={href}>
            <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
            <span>{label}</span>
          </Link>
        ))}
      </nav>

      <div className="sidebar-bottom">
        <Link className="nav-link" href="/#help">
          <CircleHelp size={18} strokeWidth={1.8} aria-hidden="true" />
          <span>Помощь</span>
        </Link>
        <div className="privacy-note">
          <span className="privacy-dot" aria-hidden="true" />
          Личное рабочее пространство
        </div>
      </div>
    </aside>
  );
}