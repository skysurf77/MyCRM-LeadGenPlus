import { describe, expect, it } from "vitest";
import phones from "@/lib/__fixtures__/phones.json";
import { normalizePhone } from "@/lib/phone";
import { mergeTags, normalizeTag, hasTag, tagFacetOptions, SHARED_PHONE_TAG } from "@/lib/tags";
import { barPercent, toScoreBars } from "@/lib/scoreBreakdown";
import { isSameEstablishment, isSimilarName, postalCodesConflict } from "@/lib/dedup";

describe("normalizePhone (miroir de public.normalize_phone_e164)", () => {
  it.each(phones as { input: string; expected: string | null }[])(
    "%o",
    ({ input, expected }) => {
      expect(normalizePhone(input)).toBe(expected);
    }
  );

  it("null / undefined → null", () => {
    expect(normalizePhone(null)).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });
});

describe("tags", () => {
  it("normalise : espaces, virgules, longueur", () => {
    expect(normalizeTag("  Avis   négatifs ")).toBe("Avis négatifs");
    expect(normalizeTag("a,b")).toBe("a b");
    expect(normalizeTag("   ")).toBeNull();
    expect(normalizeTag(42)).toBeNull();
    expect(normalizeTag("x".repeat(80))).toHaveLength(50);
  });

  it("union sans doublon, insensible à la casse, la casse en base gagne", () => {
    expect(mergeTags(["Sponsorisé"], ["sponsorisé", "Planity"])).toEqual([
      "Sponsorisé",
      "Planity",
    ]);
  });

  it("null / absent côté entrant = l'existant est conservé (jamais effacé)", () => {
    expect(mergeTags(["Réseau"], null)).toEqual(["Réseau"]);
    expect(mergeTags(["Réseau"], undefined)).toEqual(["Réseau"]);
    expect(mergeTags(["Réseau"], [])).toEqual(["Réseau"]);
    expect(mergeTags(null, null)).toEqual([]);
  });

  it("hasTag et facette", () => {
    expect(hasTag(["Téléphone partagé"], "téléphone PARTAGÉ")).toBe(true);
    expect(hasTag(null, SHARED_PHONE_TAG)).toBe(false);
    expect(
      tagFacetOptions([{ tags: ["Planity", "Réseau"] }, { tags: ["planity"] }, null, {}])
    ).toEqual([
      { value: "Planity", label: "Planity", count: 2 },
      { value: "Réseau", label: "Réseau", count: 1 },
    ]);
  });
});

describe("toScoreBars", () => {
  it("format hérité (fiche de démo Le Petit Bouchon) → 4 barres inchangées", () => {
    const petitBouchon = {
      rating: { factor: 1.0, points: 30.0, weight: 30 },
      reviews: { factor: 1.0, points: 30.0, weight: 30 },
      web_presence: { factor: 1.0, points: 25.0, weight: 25 },
      category: { factor: 1.0, points: 15.0, weight: 15 },
      disqualified: false,
    };
    const v = toScoreBars(petitBouchon);
    expect(v.format).toBe("legacy");
    expect(v.disqualified).toBe(false);
    expect(v.bars).toEqual([
      { label: "Note Google", score: 30, max: 30 },
      { label: "Nombre d'avis", score: 30, max: 30 },
      { label: "Présence web", score: 25, max: 25 },
      { label: "Catégorie", score: 15, max: 15 },
    ]);
  });

  it("format hérité disqualifié", () => {
    const v = toScoreBars({
      rating: { factor: 0, points: 0, weight: 30 },
      disqualified: true,
    });
    expect(v.disqualified).toBe(true);
    expect(v.bars).toHaveLength(1);
  });

  it("format générique : libellés libres, entrées invalides écartées", () => {
    const v = toScoreBars([
      { label: "Avis négatifs", score: 18, max: 25 },
      { label: "Sponsorisé", score: -5, max: 10 },
      { label: "", score: 1, max: 2 },
      { label: "Max nul", score: 1, max: 0 },
      "n'importe quoi",
    ]);
    expect(v.format).toBe("generic");
    expect(v.bars.map((b) => b.label)).toEqual(["Avis négatifs", "Sponsorisé"]);
  });

  it("null ou forme inconnue → aucune barre", () => {
    expect(toScoreBars(null).bars).toEqual([]);
    expect(toScoreBars({ foo: 1 }).format).toBe("none");
  });

  it("largeur bornée", () => {
    expect(barPercent({ label: "x", score: 18, max: 24 })).toBe(75);
    expect(barPercent({ label: "x", score: -5, max: 10 })).toBe(0);
    expect(barPercent({ label: "x", score: 30, max: 10 })).toBe(100);
  });
});

describe("rapprochement d'établissements", () => {
  it("noms proches", () => {
    expect(isSimilarName("Le Petit Bouchon", "LE PETIT BOUCHON SARL")).toBe(true);
    expect(isSimilarName("Petit Bouchon", "Le Petit Bouchon (Lyon 2e)")).toBe(true);
    expect(isSimilarName("Boulangerie Saint-Michel", "Boulangerie St Michel")).toBe(true);
    expect(isSimilarName("Bistro du coin", "Restaurant Chez Paul")).toBe(false);
    expect(isSimilarName(null, "x")).toBe(false);
  });

  it("même établissement = même code postal connu + nom proche", () => {
    expect(
      isSameEstablishment(
        { name: "Le Petit Bouchon", postal_code: "69002" },
        { name: "Petit Bouchon", postal_code: "69 002" }
      )
    ).toBe(true);
    expect(
      isSameEstablishment(
        { name: "Le Petit Bouchon", postal_code: "69002" },
        { name: "Le Petit Bouchon", postal_code: "69003" }
      )
    ).toBe(false);
    expect(
      isSameEstablishment(
        { name: "Le Petit Bouchon", postal_code: null },
        { name: "Le Petit Bouchon", postal_code: "69002" }
      )
    ).toBe(false);
  });

  it("conflit de codes postaux seulement si les deux sont connus", () => {
    expect(postalCodesConflict("69002", "69003")).toBe(true);
    expect(postalCodesConflict("69002", null)).toBe(false);
    expect(postalCodesConflict(" 69002", "69002")).toBe(false);
  });
});
