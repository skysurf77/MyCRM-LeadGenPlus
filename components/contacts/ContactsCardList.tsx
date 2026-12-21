"use client";

import { useMemo, useState } from "react";
import { Building2, ChevronRight, Mail, Phone } from "lucide-react";
import { TierBadge } from "@/components/TierBadge";
import {
  contactName,
  ENRICHMENT_LABELS,
  type ContactWithCompany,
} from "@/lib/types";

const PAGE_SIZE = 50;

/** Liste mobile (< lg) des contacts : une carte verticale par contact.
 *  Le haut de la carte ouvre le tiroir d'édition ; téléphone et email sont des
 *  liens directs (`tel:` / `mailto:`), séparés du bouton pour ne jamais
 *  imbriquer deux éléments interactifs. Même ordre que le tableau desktop par
 *  défaut (entreprise A→Z). Rendu par tranches de 50 pour rester fluide. */
export function ContactsCardList({
  data,
  onSelect,
}: {
  data: ContactWithCompany[];
  onSelect: (c: ContactWithCompany) => void;
}) {
  const [visible, setVisible] = useState(PAGE_SIZE);
  const sorted = useMemo(
    () =>
      [...data].sort((a, b) =>
        (a.companies?.name ?? "").localeCompare(b.companies?.name ?? "", "fr")
      ),
    [data]
  );
  const shown = sorted.slice(0, visible);
  const remaining = sorted.length - shown.length;

  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <ul className="space-y-3 p-4">
        {shown.map((c) => {
          const co = c.companies;
          return (
            <li key={c.id} className="rounded-lg border bg-background shadow-card">
              <button
                type="button"
                onClick={() => onSelect(c)}
                className="flex w-full items-center gap-3 rounded-lg p-3.5 text-left transition-colors active:bg-brand-soft/40"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words font-medium leading-snug">
                      {contactName(c)}
                    </span>
                    {co && (
                      <TierBadge
                        tier={co.lead_tier}
                        score={co.lead_score}
                        className="shrink-0"
                      />
                    )}
                  </div>

                  {c.title && (
                    <p className="break-words text-sm leading-snug text-muted-foreground">
                      {c.title}
                    </p>
                  )}

                  {co && (
                    <p className="flex items-start gap-1 text-xs text-muted-foreground">
                      <Building2 className="mt-px h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 break-words">
                        {co.name}
                        {co.city ? ` · ${co.city}` : ""}
                      </span>
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5">
                    {c.is_decision_maker && (
                      <span className="rounded bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold text-brand">
                        DÉCIDEUR
                      </span>
                    )}
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {ENRICHMENT_LABELS[c.enrichment_status]}
                    </span>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>

              {(c.phone || c.email) && (
                <div className="flex flex-col border-t px-1.5 py-1">
                  {c.phone && (
                    <a
                      href={`tel:${c.phone.replace(/\s/g, "")}`}
                      className="flex min-h-10 items-center gap-2 rounded-md px-2 text-sm font-medium text-brand active:bg-muted"
                    >
                      <Phone className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 break-all tabular-nums">{c.phone}</span>
                    </a>
                  )}
                  {c.email && (
                    <a
                      href={`mailto:${c.email}`}
                      className="flex min-h-10 items-center gap-2 rounded-md px-2 text-sm font-medium text-brand active:bg-muted"
                    >
                      <Mail className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 break-all">{c.email}</span>
                    </a>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {remaining > 0 && (
        <div className="px-4 pb-6">
          <button
            type="button"
            onClick={() => setVisible((v) => v + PAGE_SIZE)}
            className="h-11 w-full rounded-md border border-border bg-background text-sm font-medium hover:bg-muted"
          >
            Afficher {Math.min(PAGE_SIZE, remaining)} de plus ({remaining} restants)
          </button>
        </div>
      )}
    </div>
  );
}
