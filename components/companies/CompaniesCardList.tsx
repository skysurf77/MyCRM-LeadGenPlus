"use client";

import { useMemo, useState } from "react";
import { ChevronRight, MapPin, Star } from "lucide-react";
import { TierBadge } from "@/components/TierBadge";
import { formatNumber, formatRating } from "@/lib/utils";
import { LIFECYCLE_LABELS, type Company } from "@/lib/types";

const PAGE_SIZE = 50;

/** Liste mobile (< lg) des entreprises : une carte verticale par fiche, avec
 *  l'essentiel pour décider d'appeler. Toute la carte ouvre la fiche prospect.
 *  Même ordre que le tableau desktop par défaut (score décroissant).
 *  Rendu par tranches de 50 pour rester fluide avec 2 000 fiches. */
export function CompaniesCardList({
  data,
  onSelect,
}: {
  data: Company[];
  onSelect: (c: Company) => void;
}) {
  const [visible, setVisible] = useState(PAGE_SIZE);
  const sorted = useMemo(
    () => [...data].sort((a, b) => b.lead_score - a.lead_score),
    [data]
  );
  const shown = sorted.slice(0, visible);
  const remaining = sorted.length - shown.length;

  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <ul className="space-y-3 p-4">
        {shown.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => onSelect(c)}
              className="flex w-full items-center gap-3 rounded-lg border bg-background p-3.5 text-left shadow-card transition-colors active:bg-brand-soft/40"
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 break-words font-medium leading-snug">
                    {c.name}
                  </span>
                  <TierBadge tier={c.lead_tier} score={c.lead_score} className="shrink-0" />
                </div>

                <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {[c.city, c.category].filter(Boolean).join(" · ") || "—"}
                  </span>
                </p>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Star className="h-3.5 w-3.5 text-tier-b" />
                    {formatRating(c.rating)}
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {formatNumber(c.reviews_count)} avis
                  </span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {LIFECYCLE_LABELS[c.lifecycle_status]}
                  </span>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
      </ul>

      {remaining > 0 && (
        <div className="px-4 pb-6">
          <button
            type="button"
            onClick={() => setVisible((v) => v + PAGE_SIZE)}
            className="h-11 w-full rounded-md border border-border bg-background text-sm font-medium hover:bg-muted"
          >
            Afficher {Math.min(PAGE_SIZE, remaining)} de plus ({remaining} restantes)
          </button>
        </div>
      )}
    </div>
  );
}
