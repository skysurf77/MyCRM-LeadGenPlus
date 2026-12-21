"use client";

import { Search, X } from "lucide-react";
import { FacetFilter, type FacetOption } from "@/components/FacetFilter";
import { RangeFilter } from "@/components/RangeFilter";
import { useFilters } from "@/store/useFilters";
import { activeFilterCount } from "@/lib/filters";
import { cn } from "@/lib/utils";
import type { LeadTier } from "@/lib/types";

const TIERS: { tier: LeadTier; label: string; cls: string }[] = [
  { tier: "A", label: "A", cls: "data-[on=true]:bg-tier-a data-[on=true]:text-white" },
  { tier: "B", label: "B", cls: "data-[on=true]:bg-tier-b data-[on=true]:text-white" },
  { tier: "C", label: "C", cls: "data-[on=true]:bg-tier-c data-[on=true]:text-white" },
  { tier: "D", label: "D", cls: "data-[on=true]:bg-tier-d data-[on=true]:text-white" },
];

export function FilterBar({
  cities,
  categories,
  batches,
  tags = [],
  extra,
  searchPlaceholder = "Rechercher une entreprise, ville…",
  responsive = false,
}: {
  cities: FacetOption[];
  categories: FacetOption[];
  batches: FacetOption[];
  /** Tags génériques (LeadGenEngine). Filtre en ET : tous les tags cochés. */
  tags?: FacetOption[];
  /** Filtres propres à un onglet (ex. statut d'enrichissement sur Contacts). */
  extra?: React.ReactNode;
  searchPlaceholder?: string;
  /** Mise en page mobile (< lg) : recherche pleine largeur, puis une rangée
   *  de filtres à défilement horizontal. Opt-in pour ne pas modifier les
   *  onglets qui n'ont pas encore été adaptés. Rendu desktop (lg+) identique. */
  responsive?: boolean;
}) {
  const f = useFilters();
  const count = activeFilterCount(f.snapshot());
  const r = responsive;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-b bg-background px-6 py-3",
        r && "max-lg:px-4"
      )}
    >
      {/* Recherche */}
      <div className={cn("relative", r && "w-full lg:w-auto")}>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={f.search}
          onChange={(e) => f.setSearch(e.target.value)}
          placeholder={searchPlaceholder}
          className={cn(
            "h-9 w-64 rounded-md border border-input bg-background pl-8 pr-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            // text-base (16 px) évite le zoom automatique d'iOS au focus.
            r && "max-lg:h-10 max-lg:w-full max-lg:text-base"
          )}
        />
      </div>

      {/* Rangée de filtres : défilement horizontal sur mobile ; « contents » à
          partir de lg (ou hors mode responsive), donc les filtres redeviennent
          des enfants directs de la barre, exactement comme avant. */}
      <div
        className={cn(
          r
            ? "-mx-4 flex w-[calc(100%+2rem)] items-center gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] lg:contents [&::-webkit-scrollbar]:hidden"
            : "contents"
        )}
      >
      {/* Tiers */}
      <div
        className={cn(
          "flex items-center gap-1 rounded-md border border-border p-0.5",
          r && "shrink-0"
        )}
      >
        {TIERS.map((t) => {
          const on = f.tiers.includes(t.tier);
          return (
            <button
              key={t.tier}
              type="button"
              data-on={on}
              onClick={() => f.toggleTier(t.tier)}
              className={cn(
                "h-7 w-7 rounded text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted",
                r && "max-lg:h-9 max-lg:w-9",
                t.cls
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <FacetFilter
        label="Ville"
        options={cities}
        selected={f.cities}
        onToggle={f.toggleCity}
        mobileSheet={r}
      />
      <FacetFilter
        label="Catégorie"
        options={categories}
        selected={f.categories}
        onToggle={f.toggleCategory}
        mobileSheet={r}
      />
      <FacetFilter
        label="Campagne"
        options={batches}
        selected={f.batchId ? [f.batchId] : []}
        onToggle={(v) => f.setBatch(f.batchId === v ? null : v)}
        mobileSheet={r}
      />
      {(tags.length > 0 || f.tags.length > 0) && (
        <FacetFilter
          label="Tags"
          options={withSelected(tags, f.tags)}
          selected={f.tags}
          onToggle={f.toggleTag}
          mobileSheet={r}
        />
      )}

      <RangeFilter
        label="Note"
        min={f.ratingMin}
        max={f.ratingMax}
        step={0.1}
        placeholderMin="0"
        placeholderMax="5"
        onChange={(mn, mx) => f.setRange("rating", mn, mx)}
        mobileSheet={r}
      />
      <RangeFilter
        label="Avis"
        min={f.reviewsMin}
        max={f.reviewsMax}
        placeholderMin="0"
        placeholderMax="999"
        onChange={(mn, mx) => f.setRange("reviews", mn, mx)}
        mobileSheet={r}
      />
      <RangeFilter
        label="Score"
        min={f.scoreMin}
        max={f.scoreMax}
        placeholderMin="0"
        placeholderMax="100"
        onChange={(mn, mx) => f.setRange("score", mn, mx)}
        mobileSheet={r}
      />

      {extra}

      {count > 0 && (
        <button
          type="button"
          onClick={f.reset}
          className={cn(
            "flex h-9 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground",
            r && "shrink-0 whitespace-nowrap max-lg:h-10"
          )}
        >
          <X className="h-3.5 w-3.5" />
          Effacer ({count})
        </button>
      )}
      </div>
    </div>
  );
}

/** Un tag coché (ex. via un lien partagé) reste visible et décochable même
 *  s'il n'apparaît dans aucune fiche chargée. */
function withSelected(options: FacetOption[], selected: string[]): FacetOption[] {
  const known = new Set(options.map((o) => o.value));
  const missing = selected
    .filter((v) => !known.has(v))
    .map((v) => ({ value: v, label: v, count: 0 }));
  return [...options, ...missing];
}
