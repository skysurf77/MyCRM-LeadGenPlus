import { describe, expect, it } from "vitest";
import {
  EMPTY_FILTERS,
  activeFilterCount,
  filtersToParams,
  matchesCompany,
  paramsToFilters,
} from "@/lib/filters";
import type { Company } from "@/lib/types";

const company = (tags: string[]) =>
  ({ name: "X", lead_tier: "A", lead_score: 80, tags }) as unknown as Company;

describe("filtre par tags (ET)", () => {
  it("la fiche doit porter TOUS les tags cochés, sans tenir compte de la casse", () => {
    const f = { ...EMPTY_FILTERS, tags: ["Planity", "avis négatifs"] };
    expect(matchesCompany(company(["Planity", "Avis négatifs", "Réseau"]), f)).toBe(true);
    expect(matchesCompany(company(["Planity"]), f)).toBe(false);
    expect(matchesCompany(company([]), f)).toBe(false);
  });

  it("fiche sans colonne tags (avant migration) : filtrée sans erreur", () => {
    const f = { ...EMPTY_FILTERS, tags: ["Planity"] };
    expect(matchesCompany({ name: "X", lead_tier: "A", lead_score: 1 } as Company, f)).toBe(false);
    expect(matchesCompany({ name: "X", lead_tier: "A", lead_score: 1 } as Company, EMPTY_FILTERS)).toBe(true);
  });

  it("aller-retour URL et compteur", () => {
    const f = { ...EMPTY_FILTERS, tags: ["Sponsorisé", "Téléphone partagé"] };
    const p = filtersToParams(f);
    expect(p.get("tags")).toBe("Sponsorisé,Téléphone partagé");
    expect(paramsToFilters(p).tags).toEqual(["Sponsorisé", "Téléphone partagé"]);
    expect(activeFilterCount(f)).toBe(1);
  });
});
