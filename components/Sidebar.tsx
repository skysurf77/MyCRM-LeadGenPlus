"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  Users,
  KanbanSquare,
  CheckSquare,
  BarChart3,
  Radar,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useFilters } from "@/store/useFilters";
import { useMobileNav } from "@/store/useMobileNav";
import { filtersToParams } from "@/lib/filters";

const NAV = [
  { href: "/companies", label: "Entreprises", icon: Building2 },
  { href: "/contacts", label: "Contacts", icon: Users },
  { href: "/pipeline", label: "Pipeline", icon: KanbanSquare },
  { href: "/tasks", label: "Tâches", icon: CheckSquare },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
];

/** Contenu commun à la sidebar desktop et au tiroir mobile. */
function SidebarContent({
  onClose,
  onNavigate,
}: {
  /** Présent uniquement dans le tiroir mobile : affiche le bouton fermer. */
  onClose?: () => void;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  // Les filtres actifs suivent l'utilisateur d'un onglet à l'autre.
  const filters = useFilters();
  const qs = filtersToParams(filters.snapshot()).toString();

  return (
    <>
      <div className="flex h-14 items-center gap-2 border-b px-5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Radar className="h-5 w-5" />
        </span>
        <div className="leading-tight">
          <div className="text-sm font-semibold">MyCRM</div>
          <div className="text-[11px] text-muted-foreground">LeadGenPlus</div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le menu"
            className="-mr-2 ml-auto flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto p-3">
        {NAV.map((item) => {
          const active =
            pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={qs ? `${item.href}?${qs}` : item.href}
              onClick={onNavigate}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-brand-soft text-brand"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="border-t p-3 text-[11px] text-muted-foreground">
        CRM complet · 5 onglets
      </div>
    </>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const open = useMobileNav((s) => s.open);
  const setOpen = useMobileNav((s) => s.setOpen);
  const close = () => setOpen(false);

  // Ferme le tiroir à chaque changement de route.
  useEffect(() => {
    setOpen(false);
  }, [pathname, setOpen]);

  // Touche Échap pour fermer, uniquement quand le tiroir est ouvert.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  return (
    <>
      {/* Desktop (>= lg) : sidebar fixe, identique à l'existant. */}
      <aside className="hidden w-60 shrink-0 flex-col border-r bg-surface lg:flex">
        <SidebarContent />
      </aside>

      {/* Mobile / tablette (< lg) : tiroir par-dessus le contenu. */}
      {open && (
        <div className="lg:hidden">
          <div
            className="fixed inset-0 z-40 bg-black/40"
            onClick={close}
            aria-hidden="true"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Menu de navigation"
            className="fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r bg-surface shadow-xl"
          >
            <SidebarContent onClose={close} onNavigate={close} />
          </aside>
        </div>
      )}
    </>
  );
}
