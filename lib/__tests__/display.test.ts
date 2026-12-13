import { describe, expect, it } from "vitest";
import {
  displayCampaignName,
  displaySource,
  parseRecommendedAngle,
  splitCompetitor,
} from "@/lib/display";

describe("displaySource", () => {
  it.each([
    ["LeadGenEngine_Apify_GMaps", "LeadGenPlus"],
    ["LeadGenEngine", "LeadGenPlus"],
    ["leadgenengine_v2", "LeadGenPlus"],
    ["Apify", "LeadGenPlus"],
    ["Import_GMaps", "LeadGenPlus"],
    ["Saisie manuelle", "Saisie manuelle"],
  ])("%s → %s", (input, expected) => {
    expect(displaySource(input)).toBe(expected);
  });

  it("vide / null → null", () => {
    expect(displaySource(null)).toBeNull();
    expect(displaySource("  ")).toBeNull();
  });
});

describe("displayCampaignName", () => {
  it("nom par défaut → nom public", () => {
    expect(displayCampaignName("LeadGenEngine — 12/12/2026")).toBe("LeadGenPlus — 12/12/2026");
  });
  it("nom libre inchangé", () => {
    expect(displayCampaignName("Coiffeurs Lyon")).toBe("Coiffeurs Lyon");
  });
  it("null → null", () => {
    expect(displayCampaignName(null)).toBeNull();
  });
});

const FULL =
  "Quick Win note · 6 avis négatifs (1–2★) · Objectif : 15 avis 5★ pour passer devant CONNIVENCE (3,3 km, 4,3★, 96 avis) en note Google · Plan B : Duo des Arènes (2,8 km, 4,6★, 69 avis), ~2 à 3 avis 5★ par semaine pendant 3 mois (38 au total).";

describe("parseRecommendedAngle", () => {
  it("découpe constat / objectif / plan B", () => {
    expect(parseRecommendedAngle(FULL)).toEqual({
      lead: "Quick Win note · 6 avis négatifs (1–2★)",
      objective: {
        label: "Objectif :",
        body: "15 avis 5★ pour passer devant CONNIVENCE (3,3 km, 4,3★, 96 avis) en note Google",
      },
      planB: {
        label: "Plan B :",
        body: "Duo des Arènes (2,8 km, 4,6★, 69 avis), ~2 à 3 avis 5★ par semaine pendant 3 mois (38 au total).",
      },
    });
  });

  it("sans Plan B", () => {
    const p = parseRecommendedAngle("Défensif · Objectif : rester devant X (1 km, 4,5★, 30 avis)");
    expect(p.lead).toBe("Défensif");
    expect(p.objective?.body).toBe("rester devant X (1 km, 4,5★, 30 avis)");
    expect(p.planB).toBeNull();
  });

  it("sans aucun libellé : texte brut conservé", () => {
    const p = parseRecommendedAngle("Rattrapage en volume · 12 avis en retard");
    expect(p).toEqual({ lead: "Rattrapage en volume · 12 avis en retard", objective: null, planB: null });
  });

  it("libellé sans espace et en tête", () => {
    const p = parseRecommendedAngle("Objectif: 5 avis");
    expect(p.lead).toBeNull();
    expect(p.objective).toEqual({ label: "Objectif :", body: "5 avis" });
  });

  it("vide → rien", () => {
    expect(parseRecommendedAngle("")).toEqual({ lead: null, objective: null, planB: null });
  });
});

describe("splitCompetitor", () => {
  it("passer devant", () => {
    const s = splitCompetitor("15 avis 5★ pour passer devant CONNIVENCE (3,3 km) en note Google");
    expect(s).toEqual({
      before: "15 avis 5★ pour passer devant ",
      competitor: "CONNIVENCE",
      after: " (3,3 km) en note Google",
    });
  });

  it("face à, nom composé", () => {
    const s = splitCompetitor("tenir face à Duo des Arènes (2,8 km)");
    expect(s.competitor).toBe("Duo des Arènes");
    expect(s.before + s.competitor + s.after).toBe("tenir face à Duo des Arènes (2,8 km)");
  });

  it("pas de parenthèse : aucun surlignage", () => {
    expect(splitCompetitor("atteindre 4,5★ devant la moyenne").competitor).toBeNull();
  });

  it("Premier palier sans concurrent", () => {
    expect(splitCompetitor("8 avis 5★ pour atteindre 4,0★ (premier palier)").competitor).toBeNull();
  });
});
