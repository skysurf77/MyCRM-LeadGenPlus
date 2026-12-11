// Rapprochement d'établissements : « est-ce la même fiche ? ».
// Utilisé par l'import LeadGenEngine quand le google_place_id ne correspond
// à aucune fiche mais que le téléphone normalisé, lui, correspond.

/** Formes juridiques retirées avant comparaison. */
const LEGAL_FORMS = new Set(["sarl", "sas", "sasu", "eurl", "snc", "sa", "ei", "eirl", "sci"]);

/** Seuil du coefficient de Dice (bigrammes) au-delà duquel deux noms sont
 *  considérés comme proches. */
export const NAME_SIMILARITY_THRESHOLD = 0.8;

export function normalizeName(name: string | null | undefined): string {
  if (!name) return "";
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !LEGAL_FORMS.has(w))
    .join(" ")
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const compact = s.replace(/ /g, "");
  const out = new Map<string, number>();
  for (let i = 0; i < compact.length - 1; i++) {
    const g = compact.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Coefficient de Dice sur les bigrammes, entre 0 et 1. */
export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ga = bigrams(na);
  const gb = bigrams(nb);
  let total = 0;
  for (const n of ga.values()) total += n;
  for (const n of gb.values()) total += n;
  if (total === 0) return 0;
  let inter = 0;
  for (const [g, n] of ga) inter += Math.min(n, gb.get(g) ?? 0);
  return (2 * inter) / total;
}

/** Noms proches : identiques, l'un contenu dans l'autre (au moins 4
 *  caractères), ou Dice ≥ seuil. */
export function isSimilarName(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  if (short.length >= 4 && long.includes(short)) return true;
  return nameSimilarity(na, nb) >= NAME_SIMILARITY_THRESHOLD;
}

function normPostal(cp: string | null | undefined): string | null {
  const v = (cp ?? "").replace(/\s+/g, "");
  return v === "" ? null : v;
}

interface Place {
  name?: string | null;
  postal_code?: string | null;
}

/** Même établissement : même code postal (connu des deux côtés) ET nom proche. */
export function isSameEstablishment(a: Place, b: Place): boolean {
  const ca = normPostal(a.postal_code);
  const cb = normPostal(b.postal_code);
  if (!ca || !cb || ca !== cb) return false;
  return isSimilarName(a.name, b.name);
}

/** Codes postaux connus des deux côtés et différents : deux lieux distincts
 *  (typiquement le standard partagé d'un réseau). */
export function postalCodesConflict(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const ca = normPostal(a);
  const cb = normPostal(b);
  return !!ca && !!cb && ca !== cb;
}
