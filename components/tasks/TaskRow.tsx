"use client";

import { Phone, Mail, Linkedin, RotateCcw, Presentation, Circle, Flag } from "lucide-react";
import { TierBadge } from "@/components/TierBadge";
import { cn } from "@/lib/utils";
import { formatDueDate, relativeDueLabel, type UrgencyBucket } from "@/lib/tasks";
import {
  contactName,
  TASK_TYPE_LABELS,
  type TaskType,
  type TaskWithRelations,
} from "@/lib/types";

const TYPE_ICONS: Record<TaskType, React.ComponentType<{ className?: string }>> = {
  call: Phone,
  email: Mail,
  linkedin: Linkedin,
  follow_up: RotateCcw,
  demo: Presentation,
  other: Circle,
};

export function TaskRow({
  task,
  bucket,
  onToggle,
  onEdit,
  onOpenCompany,
}: {
  task: TaskWithRelations;
  bucket: UrgencyBucket;
  onToggle: (t: TaskWithRelations) => void;
  onEdit: (t: TaskWithRelations) => void;
  onOpenCompany: (companyId: string) => void;
}) {
  const Icon = TYPE_ICONS[task.type] ?? Circle;
  const done = task.status === "done";
  const co = task.companies;

  return (
    <div
      onClick={() => onEdit(task)}
      className={cn(
        "group flex cursor-pointer items-center gap-3 border-b px-6 py-2.5 transition-colors hover:bg-brand-soft/40",
        // Mobile (< lg) : alignement en haut (titre sur plusieurs lignes),
        // marges réduites et retour visuel au toucher.
        "max-lg:items-start max-lg:px-4 max-lg:py-3 max-lg:active:bg-brand-soft/40",
        done && "opacity-60"
      )}
    >
      {/* Case à cocher rapide. Sur mobile, le label offre une zone de toucher
          de 40 × 40 px (marges négatives : l'encombrement reste celui d'une
          ligne de titre) ; sur desktop il épouse la case, rendu inchangé. */}
      <label
        onClick={(e) => e.stopPropagation()}
        className="flex shrink-0 cursor-pointer items-center justify-center max-lg:-my-2.5 max-lg:-ml-2.5 max-lg:h-10 max-lg:w-10"
      >
        <input
          type="checkbox"
          checked={done}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggle(task)}
          aria-label={done ? "Rouvrir la tâche" : "Marquer comme terminée"}
          className="h-4 w-4 shrink-0 cursor-pointer rounded border-input accent-[hsl(var(--brand))] max-lg:h-5 max-lg:w-5"
        />
      </label>

      {/* Priorité haute : un fanion, jamais la couleur seule */}
      <span className="w-4 shrink-0 max-lg:hidden">
        {task.priority === "haute" && !done && (
          <Flag className="h-3.5 w-3.5 text-chart-bad" aria-label="Priorité haute" />
        )}
      </span>

      {/* Intitulé + contexte (type · entreprise · contact) */}
      <div className="min-w-0 flex-1">
        {/* Mobile : titre complet sur plusieurs lignes ; desktop : tronqué. */}
        <div
          className={cn(
            "text-sm font-medium max-lg:break-words max-lg:leading-snug lg:truncate",
            done && "line-through"
          )}
        >
          {task.priority === "haute" && !done && (
            <Flag
              className="mb-0.5 mr-1 inline h-3.5 w-3.5 text-chart-bad lg:hidden"
              aria-label="Priorité haute"
            />
          )}
          {task.title}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden text-xs text-muted-foreground max-lg:mt-1 max-lg:flex-wrap max-lg:gap-y-1">
          <Icon className="h-3 w-3 shrink-0" />
          <span className="shrink-0">{TASK_TYPE_LABELS[task.type]}</span>

          {/* L'entreprise est toujours nommée, et ouvre sa fiche sans
              déclencher le clic de la ligne (qui ouvrirait la tâche). */}
          {co && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenCompany(co.id);
                }}
                title={`Ouvrir la fiche de ${co.name}`}
                className="font-medium text-brand hover:underline max-lg:min-w-0 max-lg:break-words max-lg:text-left lg:max-w-[14rem] lg:truncate"
              >
                {co.name}
              </button>
            </>
          )}

          {!co && (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0 italic">Rappel interne</span>
            </>
          )}

          {task.contacts && (
            <>
              <span aria-hidden>·</span>
              <span className="max-lg:break-words lg:truncate">{contactName(task.contacts)}</span>
            </>
          )}
        </div>
      </div>

      {/* Score : colonne alignée, scannable verticalement.
          Le nom de l'entreprise vit sur la ligne secondaire, pas ici. */}
      <div className="hidden w-20 shrink-0 justify-start md:flex">
        {co ? (
          <TierBadge tier={co.lead_tier} score={co.lead_score} />
        ) : (
          <span className="text-xs text-muted-foreground/40" aria-hidden>
            —
          </span>
        )}
      </div>

      {/* Échéance */}
      <div className="w-32 shrink-0 text-right max-lg:w-auto max-lg:whitespace-nowrap">
        <div
          className={cn(
            "text-xs font-medium tabular-nums",
            bucket === "overdue" && "text-chart-bad",
            bucket === "today" && "text-accent",
            (bucket === "upcoming" || bucket === "done") && "text-muted-foreground"
          )}
        >
          {done ? formatDueDate(task.due_date) : relativeDueLabel(task.due_date)}
        </div>
        {!done && task.due_date && (
          <div className="text-[11px] tabular-nums text-muted-foreground">
            {formatDueDate(task.due_date)}
          </div>
        )}
      </div>
    </div>
  );
}
