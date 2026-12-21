import { cn } from "@/lib/utils";

/** Carte de KPI. Le nombre est la visualisation : pas de graphique à une barre.
 *  Chiffres proportionnels (pas de `tabular-nums` sur une grande valeur isolée). */
export function StatTile({
  label,
  value,
  unit,
  hint,
  tone = "neutral",
  className,
}: {
  label: string;
  value: string;
  /** Unité accolée à la valeur (ex. « /mois »). Desktop : même corps que la
   *  valeur, rendu identique à une chaîne concaténée. Mobile : plus discrète,
   *  pour que le montant tienne dans une tuile à demi-largeur. */
  unit?: string;
  hint?: string;
  tone?: "neutral" | "good" | "accent";
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-xl border bg-background p-4 max-lg:p-3", className)}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={cn(
          "mt-1 text-2xl font-semibold leading-tight max-lg:break-words max-lg:text-xl",
          tone === "good" && "text-chart-good",
          tone === "accent" && "text-accent"
        )}
      >
        {value}
        {unit && (
          <span className="max-lg:ml-0.5 max-lg:text-xs max-lg:font-medium max-lg:text-muted-foreground">
            {unit}
          </span>
        )}
      </div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}
