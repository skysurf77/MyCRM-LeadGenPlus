"use client";

import { barPercent, toScoreBars } from "@/lib/scoreBreakdown";
import type { Company } from "@/lib/types";

/** Bloc « Détail du score » du panneau entreprise.
 *  Les critères, libellés et plafonds viennent des données : LeadGenEngine
 *  envoie [{ label, score, max }] ; les fiches de démo et les imports CSV
 *  gardent l'ancien format du barème maison, converti par `toScoreBars()`. */
export function ScoreBreakdownPanel({ company }: { company: Company }) {
  const { bars, disqualified } = toScoreBars(company.score_breakdown);
  if (bars.length === 0 && !company.score_breakdown_text) return null;

  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Détail du score</h3>
        <span className="text-[11px] text-muted-foreground">
          {company.score_source === "engine" ? "Barème LeadGenEngine" : "Barème CRM"}
        </span>
      </div>
      {company.score_breakdown_text && (
        <p className="mb-3 rounded-md border bg-surface p-2 text-xs text-muted-foreground">
          {company.score_breakdown_text}
        </p>
      )}
      <div className="space-y-2">
        {bars.map((bar, i) => (
          <div key={`${bar.label}-${i}`}>
            <div className="mb-0.5 flex justify-between gap-2 text-xs">
              <span className="truncate text-muted-foreground">{bar.label}</span>
              <span className={`shrink-0 tabular-nums ${bar.score < 0 ? "text-tier-d" : ""}`}>
                {formatPoints(bar.score)} / {formatPoints(bar.max)}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-brand"
                style={{ width: `${barPercent(bar)}%` }}
              />
            </div>
          </div>
        ))}
        {disqualified && (
          <p className="pt-1 text-xs text-tier-d">
            ⚠ Disqualifié : aucune présence web (site/téléphone).
          </p>
        )}
      </div>
    </section>
  );
}

/** Entier tel quel, décimal avec une décimale à la française. */
function formatPoints(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(".", ",");
}
