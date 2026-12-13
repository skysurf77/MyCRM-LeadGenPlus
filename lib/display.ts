// Mise en forme d'affichage de la fiche prospect — logique PURE, sans React.
// Rien ici ne modifie la donnée en base : on ne fait que la présenter.

/** Libellé public du moteur d'enrichissement. */
export const ENGINE_DISPLAY_NAME = "LeadGenPlus";

/** Source lisible par un commercial : masque les détails techniques
 *  (Apify, GMaps…) derrière le nom public du moteur. Une source sans rapport
 *  (ex. saisie manuelle) est rendue telle quelle. */
export function displaySource(source: string | null | undefined): string | null {
  const s = source?.trim();
  if (!s) return null;
  if (/^leadgenengine/i.test(s) || /apify|gmaps/i.test(s)) return ENGINE_DISPLAY_NAME;
  return s;
}

/** Nom de campagne affiché : le nom par défaut généré à l'import
 *  (« LeadGenEngine — JJ/MM/AAAA ») est présenté sous le nom public
 *  (« LeadGenPlus — JJ/MM/AAAA »). La valeur en base reste inchangée : elle
 *  sert de clé de regroupement des imports de la journée. */
export function displayCampaignName(name: string): string;
export function displayCampaignName(name: string | null | undefined): string | null;
export function displayCampaignName(name: string | null | undefined): string | null {
  if (name == null) return null;
  return name.replace(/LeadGenEngine/gi, ENGINE_DISPLAY_NAME);
}

/** Segment titré de l'angle recommandé (« Objectif : … », « Plan B : … »). */
export interface AngleSegment {
  /** Libellé tel qu'écrit dans la donnée, ex. « Objectif : ». */
  label: string;
  /** Texte qui suit le libellé. */
  body: string;
}

/** Corps de l'objectif découpé autour du nom du concurrent visé. */
export interface ObjectiveParts {
  before: string;
  competitor: string | null;
  after: string;
}

export interface ParsedAngle {
  /** Constat d'ouverture (tout ce qui précède le premier libellé). */
  lead: string | null;
  objective: AngleSegment | null;
  planB: AngleSegment | null;
}

const MARKERS = {
  objective: /Objectif\s*:/i,
  planB: /Plan\s*B\s*:/i,
} as const;

/** Retire les séparateurs « · » et espaces aux deux extrémités d'un segment. */
function clean(text: string): string {
  return text.replace(/^[\s·•]+|[\s·•]+$/g, "");
}

/** Découpe `recommended_angle` en paragraphes. Tolérant : sans libellé
 *  reconnu, tout le texte reste dans `lead` (modes Rattrapage, Défensif,
 *  Premier palier, fiches sans Plan B…). */
export function parseRecommendedAngle(text: string | null | undefined): ParsedAngle {
  const empty: ParsedAngle = { lead: null, objective: null, planB: null };
  if (!text?.trim()) return empty;

  const found = (Object.keys(MARKERS) as (keyof typeof MARKERS)[])
    .map((key) => {
      const m = MARKERS[key].exec(text);
      return m ? { key, index: m.index, label: m[0] } : null;
    })
    .filter((m): m is NonNullable<typeof m> => m !== null)
    .sort((a, b) => a.index - b.index);

  if (found.length === 0) return { ...empty, lead: clean(text) || null };

  const result: ParsedAngle = { ...empty, lead: clean(text.slice(0, found[0].index)) || null };
  found.forEach((m, i) => {
    const end = i + 1 < found.length ? found[i + 1].index : text.length;
    const body = clean(text.slice(m.index + m.label.length, end));
    const label = m.label.replace(/\s*:$/, " :");
    if (m.key === "objective") result.objective = { label, body };
    else result.planB = { label, body };
  });
  return result;
}

/** Isole le nom du concurrent dans le corps de l'objectif : texte entre
 *  « (passer) devant » / « face à » et la parenthèse ouvrante qui suit.
 *  Sans correspondance fiable, tout reste dans `before`. */
export function splitCompetitor(body: string): ObjectiveParts {
  const m = /\b(devant|face à)\s+([^()·]{1,80}?)\s*\(/i.exec(body);
  if (!m || !m[2].trim()) return { before: body, competitor: null, after: "" };
  const start = m.index + m[0].indexOf(m[2], m[1].length);
  const competitor = m[2].trim();
  return {
    before: body.slice(0, start),
    competitor,
    after: body.slice(start + m[2].length),
  };
}
