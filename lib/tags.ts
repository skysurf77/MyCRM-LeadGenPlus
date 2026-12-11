// Tags génériques des fiches entreprise (`companies.tags`).
// Le CRM ne connaît AUCUN tag métier : c'est LeadGenEngine qui les décide.
// Seule exception, le tag système posé par le dédoublonnage par téléphone.

/** Posé sur les fiches distinctes qui partagent le même numéro normalisé
 *  (standard d'un réseau, centre d'appels…). */
export const SHARED_PHONE_TAG = "Téléphone partagé";

export const MAX_TAG_LENGTH = 50;
/** Plafond par fiche, aligné sur la contrainte `companies_tags_max` (0005). */
export const MAX_TAGS_PER_COMPANY = 50;

/** Nettoie un tag : espaces réduits, virgules retirées (séparateur du
 *  paramètre d'URL `tags`), longueur bornée. `null` si vide. */
export function normalizeTag(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TAG_LENGTH)
    .trim();
  return t === "" ? null : t;
}

export function tagKey(tag: string): string {
  return tag.toLocaleLowerCase("fr");
}

/** Union sans doublon, insensible à la casse. La casse déjà en base gagne ;
 *  `null`/absent côté entrant = on garde l'existant. Jamais de retrait. */
export function mergeTags(
  existing: readonly string[] | null | undefined,
  incoming: readonly unknown[] | null | undefined
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(existing ?? []), ...(incoming ?? [])]) {
    const t = normalizeTag(raw);
    if (!t) continue;
    const k = tagKey(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.slice(0, MAX_TAGS_PER_COMPANY);
}

/** Options de la facette « Tags » (avec comptes, un par élément de la liste,
 *  comme les facettes Ville/Catégorie), triées par libellé. Les variantes de
 *  casse sont regroupées sous la première rencontrée. */
export function tagFacetOptions(
  companies: readonly ({ tags?: readonly string[] | null } | null | undefined)[]
): { value: string; label: string; count: number }[] {
  const byKey = new Map<string, { label: string; count: number }>();
  for (const c of companies) {
    for (const t of c?.tags ?? []) {
      const k = tagKey(t);
      const e = byKey.get(k);
      if (e) e.count++;
      else byKey.set(k, { label: t, count: 1 });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => a.label.localeCompare(b.label, "fr"))
    .map(({ label, count }) => ({ value: label, label, count }));
}

/** La fiche porte-t-elle ce tag ? (insensible à la casse) */
export function hasTag(tags: readonly string[] | null | undefined, tag: string): boolean {
  const k = tagKey(tag);
  return (tags ?? []).some((t) => tagKey(t) === k);
}
