// Détail du score (`companies.score_breakdown`, jsonb) — deux formats coexistent :
//
//  1. GÉNÉRIQUE (LeadGenEngine) : [{ label, score, max }, …]. Le moteur décide
//     des critères et des libellés : rien n'est codé en dur ici.
//  2. HÉRITÉ (barème maison, lib/scoring.ts) : { rating: {factor, points,
//     weight}, reviews, web_presence, category, disqualified }. C'est le format
//     des fiches de démo et des imports CSV.
//
// `toScoreBars()` ramène les deux à une liste de barres affichable.

import type { ScoreBreakdown } from "@/lib/scoring";

export interface ScoreBar {
  label: string;
  score: number;
  max: number;
}

export type StoredScoreBreakdown = ScoreBreakdown | ScoreBar[];

export const MAX_SCORE_BARS = 20;

/** Libellés du barème maison (format hérité uniquement). */
export const LEGACY_BREAKDOWN_LABELS: Record<string, string> = {
  rating: "Note Google",
  reviews: "Nombre d'avis",
  web_presence: "Présence web",
  category: "Catégorie",
};

const LEGACY_KEYS = ["rating", "reviews", "web_presence", "category"] as const;

export interface ScoreBarsView {
  bars: ScoreBar[];
  /** Fiche disqualifiée par le barème maison (format hérité seulement). */
  disqualified: boolean;
  format: "generic" | "legacy" | "none";
}

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** Une entrée du format générique est-elle exploitable ? */
export function isScoreBar(v: unknown): v is ScoreBar {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.label === "string" &&
    o.label.trim() !== "" &&
    isFiniteNumber(o.score) &&
    isFiniteNumber(o.max) &&
    o.max > 0
  );
}

export function toScoreBars(breakdown: unknown): ScoreBarsView {
  if (Array.isArray(breakdown)) {
    const bars = breakdown.filter(isScoreBar).slice(0, MAX_SCORE_BARS);
    return { bars, disqualified: false, format: bars.length ? "generic" : "none" };
  }

  if (breakdown && typeof breakdown === "object") {
    const b = breakdown as Record<string, unknown>;
    const bars: ScoreBar[] = [];
    for (const k of LEGACY_KEYS) {
      const comp = b[k] as Record<string, unknown> | undefined;
      if (!comp || typeof comp !== "object") continue;
      if (!isFiniteNumber(comp.points) || !isFiniteNumber(comp.weight)) continue;
      bars.push({ label: LEGACY_BREAKDOWN_LABELS[k], score: comp.points, max: comp.weight });
    }
    if (bars.length) {
      return { bars, disqualified: b.disqualified === true, format: "legacy" };
    }
  }

  return { bars: [], disqualified: false, format: "none" };
}

/** Largeur de barre en %, bornée à [0, 100] (une pénalité négative = 0). */
export function barPercent(bar: ScoreBar): number {
  if (bar.max <= 0) return 0;
  return Math.max(0, Math.min(100, (bar.score / bar.max) * 100));
}
