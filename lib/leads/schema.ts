// Validation du payload de POST /api/leads/import (LeadGenEngine).
//
// Principe : seuls `place_id` et `name` peuvent faire rejeter un lead. Tout
// champ d'enrichissement invalide est IGNORÉ (il devient `null`, donc la
// valeur déjà en base est conservée par `keep()`) et signalé en avertissement.
// Un lead invalide n'empêche jamais les autres d'être importés.
//
// Pièges corrigés par rapport à la première version (voir
// workflows/import_leads.md, « Leçons apprises ») :
//  - `z.coerce.number()` transforme "" en 0 ;
//  - `z.coerce.boolean()` transforme "false" en true ;
//  - une chaîne libre (« il y a 2 semaines ») écrite dans une colonne `date`
//    fait échouer l'upsert du lot entier ;
//  - `z.string().min(1)` sur un champ optionnel rejette "" et donc le lot ;
//  - `z.object` supprime silencieusement les clés inconnues.

import { z } from "zod";
import { MAX_SCORE_BARS, type ScoreBar } from "@/lib/scoreBreakdown";
import { mergeTags } from "@/lib/tags";

export const MAX_LEADS = 500;
export const MAX_INCOMING_TAGS = 30;
export const MAX_METADATA_BYTES = 10_000;
export const CAMPAIGN_TRIGGERS = ["manual", "client_form", "scheduled"] as const;

// ---- Convertisseurs tolérants (null = absent ou invalide) -----------------

function isBlank(v: unknown): boolean {
  return (
    v === undefined ||
    v === null ||
    (typeof v === "string" && v.trim() === "") ||
    (Array.isArray(v) && v.length === 0)
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export const toText =
  (max: number) =>
  (v: unknown): string | null => {
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return null;
    const s = String(v).trim().slice(0, max).trim();
    return s === "" ? null : s;
  };

export const toNumber =
  (opts: { min?: number; max?: number; int?: boolean } = {}) =>
  (v: unknown): number | null => {
    let n: number;
    if (typeof v === "number") n = v;
    else if (typeof v === "string") {
      const s = v.replace(/[\s  ]/g, "").replace(/%$/, "").replace(",", ".");
      if (s === "") return null;
      n = Number(s);
    } else return null;
    if (!Number.isFinite(n)) return null;
    if (opts.int) n = Math.round(n);
    if (opts.min !== undefined && n < opts.min) return null;
    if (opts.max !== undefined && n > opts.max) return null;
    return n;
  };

const TRUE_WORDS = new Set(["true", "1", "oui", "yes", "vrai"]);
const FALSE_WORDS = new Set(["false", "0", "non", "no", "faux"]);

export function toBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === 1) return true;
  if (v === 0) return false;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (TRUE_WORDS.has(s)) return true;
    if (FALSE_WORDS.has(s)) return false;
  }
  return null;
}

/** `YYYY-MM-DD` ou date-heure ISO → `YYYY-MM-DD` (date telle qu'écrite, sans
 *  conversion de fuseau). Toute autre forme → null. */
export function toIsoDate(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(v.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** Date-heure ISO 8601 → chaîne ISO normalisée (UTC). Sinon null. */
export function toIsoDateTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(s) || !toIsoDate(s)) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Identifiant numérique (SIREN = 9 chiffres, SIRET = 14). Accepte nombre ou
 *  chaîne formatée (« 123 456 789 »). Longueur incorrecte → null. */
export const toDigitsId =
  (length: number) =>
  (v: unknown): string | null => {
    if (typeof v !== "string" && typeof v !== "number") return null;
    const s = String(v).replace(/[\s.\- ]/g, "");
    return /^\d+$/.test(s) && s.length === length ? s : null;
  };

/** Horaires : objet { jour: horaires } ou tableau Apify [{ day, hours }]. */
export function toOpeningHours(v: unknown): Record<string, string> | null {
  const out: Record<string, string> = {};
  const put = (day: unknown, hours: unknown) => {
    const d = toText(100)(day);
    const h = Array.isArray(hours)
      ? hours.map((x) => toText(200)(x)).filter(Boolean).join(", ")
      : toText(200)(hours);
    if (d && h) out[d] = h;
  };
  if (Array.isArray(v)) {
    for (const item of v) if (isPlainObject(item)) put(item.day, item.hours);
  } else if (isPlainObject(v)) {
    for (const [k, val] of Object.entries(v)) put(k, val);
  } else return null;
  return Object.keys(out).length ? out : null;
}

/** Benchmark local : les moyennes et le top 3 sont normalisés, les clés
 *  inconnues sont CONSERVÉES (le moteur peut enrichir le format). */
export function toBenchmark(v: unknown): Record<string, unknown> | null {
  if (!isPlainObject(v)) return null;
  const num = toNumber();
  const out: Record<string, unknown> = { ...v };
  if ("avg_rating" in v) out.avg_rating = num(v.avg_rating);
  if ("avg_reviews" in v) out.avg_reviews = num(v.avg_reviews);
  if ("top_3" in v) {
    out.top_3 = Array.isArray(v.top_3)
      ? v.top_3.filter(isPlainObject).map((t) => ({
          ...t,
          name: toText(500)(t.name),
          rating: num(t.rating),
          reviews: num(t.reviews),
        }))
      : null;
  }
  return out;
}

/** Tags : tableau de chaînes, ou chaîne « a, b, c ». Normalisés, sans doublon. */
export function toTags(v: unknown): string[] | null {
  const arr = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v : null;
  if (!arr) return null;
  const tags = mergeTags([], arr.slice(0, MAX_INCOMING_TAGS * 2)).slice(0, MAX_INCOMING_TAGS);
  return tags.length ? tags : null;
}

/** Détail générique du score : [{ label, score, max }]. Les entrées
 *  invalides sont écartées ; aucune entrée valide → null. */
export function toScoreBreakdown(v: unknown): ScoreBar[] | null {
  if (!Array.isArray(v)) return null;
  const num = toNumber();
  const bars: ScoreBar[] = [];
  for (const item of v) {
    if (!isPlainObject(item)) continue;
    const label = toText(100)(item.label);
    const score = num(item.score);
    const max = num(item.max);
    if (!label || score === null || max === null || max <= 0) continue;
    bars.push({ label, score, max });
    if (bars.length >= MAX_SCORE_BARS) break;
  }
  return bars.length ? bars : null;
}

export const toEnum =
  <T extends string>(values: readonly T[], opts: { upper?: boolean } = {}) =>
  (v: unknown): T | null => {
    if (typeof v !== "string") return null;
    const s = opts.upper ? v.trim().toUpperCase() : v.trim().toLowerCase();
    return (values as readonly string[]).includes(s) ? (s as T) : null;
  };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function toEmail(v: unknown): string | null {
  const s = toText(320)(v);
  return s && EMAIL_RE.test(s) ? s.toLowerCase() : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function toUuid(v: unknown): string | null {
  return typeof v === "string" && UUID_RE.test(v.trim()) ? v.trim().toLowerCase() : null;
}

/** Champ optionnel tolérant : absent/vide → null, invalide → null. */
function field<T>(convert: (v: unknown) => T | null) {
  return z
    .unknown()
    .transform((v): T | null => (isBlank(v) ? null : convert(v)))
    .optional();
}

/** Champ obligatoire : chaîne (ou nombre) non vide. */
const requiredText = (max: number) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim().slice(0, max).trim())
    .pipe(z.string().min(1, "valeur vide"));

// ---- Schémas --------------------------------------------------------------

/** Limites des champs texte : un dépassement est TRONQUÉ (et signalé). */
export const TEXT_LIMITS: Record<string, number> = {
  category: 500,
  address: 500,
  city: 200,
  postal_code: 20,
  department: 100,
  phone: 100,
  website: 2000,
  gbp_url: 2000,
  google_maps_url: 2000,
  last_negative_review_text: 5000,
  score_breakdown_text: 5000,
  recommended_angle: 5000,
  call_script_hook: 5000,
  ai_icebreaker: 5000,
  source: 200,
  // contact
  first_name: 200,
  last_name: 200,
  title: 200,
  direct_phone: 100,
  linkedin_url: 500,
  last_negative_review: 5000,
};

const t = (k: keyof typeof TEXT_LIMITS) => field(toText(TEXT_LIMITS[k]));

export const companySchema = z.object({
  // Mappé vers `companies.google_place_id` (clé unique historique du CRM).
  place_id: requiredText(500),
  name: requiredText(500),

  category: t("category"),
  address: t("address"),
  city: t("city"),
  postal_code: t("postal_code"),
  department: t("department"),
  phone: t("phone"),
  website: t("website"),
  // Accepte les deux vocabulaires : celui du CRM et celui des scrapers.
  gbp_url: t("gbp_url"),
  google_maps_url: t("google_maps_url"),

  lat: field(toNumber({ min: -90, max: 90 })),
  lng: field(toNumber({ min: -180, max: 180 })),
  is_claimed: field(toBool),
  opening_hours: field(toOpeningHours),
  siren: field(toDigitsId(9)),
  siret: field(toDigitsId(14)),
  multi_location_count: field(toNumber({ min: 0, int: true })),

  rating: field(toNumber({ min: 0, max: 5 })),
  reviews_count: field(toNumber({ min: 0, int: true })),
  reviews_last_90_days: field(toNumber({ min: 0, int: true })),
  last_review_date: field(toIsoDate),
  negative_reviews_count_6m: field(toNumber({ min: 0, int: true })),
  owner_response_rate: field(toNumber({ min: 0, max: 100, int: true })),
  last_negative_review_text: t("last_negative_review_text"),
  last_negative_review_date: field(toIsoDate),
  reviews_needed_for_next_tier: field(toNumber({ min: 0, int: true })),
  local_competitor_benchmark: field(toBenchmark),

  // Scoring : pris en compte seulement si score ET tier sont fournis.
  lead_score: field(toNumber({ min: 0, max: 100, int: true })),
  lead_tier: field(toEnum(["A", "B", "C", "D"] as const, { upper: true })),
  score_breakdown: field(toScoreBreakdown),
  score_breakdown_text: t("score_breakdown_text"),

  recommended_angle: t("recommended_angle"),
  call_script_hook: t("call_script_hook"),
  ai_icebreaker: t("ai_icebreaker"),

  tags: field(toTags),

  source: t("source"),
  scraped_at: field(toIsoDateTime),
});

export const contactSchema = z.object({
  first_name: t("first_name"),
  last_name: t("last_name"),
  title: t("title"),
  email: field(toEmail),
  phone: t("phone"),
  direct_phone: t("direct_phone"),
  linkedin_url: t("linkedin_url"),
  email_verification_status: field(
    toEnum(["valid", "catch_all", "invalid", "unknown"] as const)
  ),
  is_decision_maker: field(toBool),
  last_negative_review: t("last_negative_review"),
  ai_icebreaker: t("ai_icebreaker"),
});

export type LeadCompany = z.output<typeof companySchema>;
export type LeadContact = z.output<typeof contactSchema>;
export interface ParsedLead {
  /** Position (0-based) dans le payload d'origine, pour les messages. */
  index: number;
  company: LeadCompany;
  contact: LeadContact | null;
}

// ---- Analyse d'un lead ----------------------------------------------------

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.length ? i.path.join(".") : "(racine)"} : ${i.message}`)
    .join(" ; ");
}

/** Champs fournis mais rejetés (devenus null) ou tronqués. */
function fieldWarnings(
  prefix: string,
  raw: Record<string, unknown>,
  parsed: Record<string, unknown>
): string[] {
  const out: string[] = [];
  for (const [k, rawVal] of Object.entries(raw)) {
    if (!(k in parsed) || isBlank(rawVal)) continue;
    const val = parsed[k];
    if (val === null || val === undefined) {
      out.push(`${prefix}.${k} ignoré (valeur invalide)`);
    } else if (
      typeof rawVal === "string" &&
      TEXT_LIMITS[k] !== undefined &&
      rawVal.trim().length > TEXT_LIMITS[k]
    ) {
      out.push(`${prefix}.${k} tronqué à ${TEXT_LIMITS[k]} caractères`);
    } else if (
      k === "score_breakdown" &&
      Array.isArray(rawVal) &&
      Array.isArray(val) &&
      val.length < rawVal.length
    ) {
      out.push(`${prefix}.score_breakdown : ${rawVal.length - val.length} barre(s) invalide(s) ignorée(s)`);
    }
  }
  return out;
}

export type LeadParseResult =
  | { ok: true; lead: ParsedLead; warnings: string[] }
  | { ok: false; error: string };

export function parseLead(raw: unknown, index: number): LeadParseResult {
  const label = `Lead ${index + 1}`;
  if (!isPlainObject(raw) || !isPlainObject(raw.company)) {
    return { ok: false, error: `${label} : objet { company, contact? } attendu.` };
  }
  const c = companySchema.safeParse(raw.company);
  if (!c.success) {
    return { ok: false, error: `${label} : ${formatIssues(c.error)}` };
  }
  const warnings = fieldWarnings("company", raw.company, c.data as Record<string, unknown>);

  let contact: LeadContact | null = null;
  if (isPlainObject(raw.contact)) {
    const ct = contactSchema.safeParse(raw.contact);
    if (ct.success) {
      contact = ct.data;
      warnings.push(...fieldWarnings("contact", raw.contact, ct.data as Record<string, unknown>));
    }
  } else if (!isBlank(raw.contact)) {
    warnings.push("contact ignoré (objet attendu)");
  }

  return {
    ok: true,
    lead: { index, company: c.data, contact },
    warnings: warnings.map((w) => `${label} : ${w}`),
  };
}

// ---- Enveloppe ------------------------------------------------------------

const leadsArray = z
  .array(z.unknown())
  .min(1, "au moins un lead")
  .max(MAX_LEADS, `au plus ${MAX_LEADS} leads`);

const envelopeSchema = z.union([
  leadsArray,
  z.looseObject({
    leads: leadsArray,
    campaign_name: z.unknown().optional(),
    owner_id: z.unknown().optional(),
    metadata: z.unknown().optional(),
  }),
]);

const metadataSchema = z.looseObject({
  trigger: z.enum(CAMPAIGN_TRIGGERS).optional(),
  query: z.string().max(500).optional(),
  location: z.string().max(500).optional(),
});

export interface Envelope {
  leads: unknown[];
  campaignName: string | null;
  ownerId: string | null;
  metadata: Record<string, unknown> | null;
  warnings: string[];
}

export type EnvelopeResult = { ok: true; envelope: Envelope } | { ok: false; error: string };

/** Accepte un tableau racine (ancien format) ou
 *  `{ leads, campaign_name?, owner_id?, metadata? }`. */
export function parseEnvelope(body: unknown): EnvelopeResult {
  const parsed = envelopeSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Requête invalide. Attendu : un tableau de { company, contact? } ou { leads: [...] } (1 à ${MAX_LEADS} leads).`,
    };
  }
  if (Array.isArray(parsed.data)) {
    return {
      ok: true,
      envelope: { leads: parsed.data, campaignName: null, ownerId: null, metadata: null, warnings: [] },
    };
  }

  const d = parsed.data;
  const warnings: string[] = [];

  const campaignName = isBlank(d.campaign_name) ? null : toText(200)(d.campaign_name);
  if (!isBlank(d.campaign_name) && !campaignName) {
    warnings.push("campaign_name ignoré (texte attendu) : nom de campagne par défaut utilisé.");
  }

  const ownerId = isBlank(d.owner_id) ? null : toUuid(d.owner_id);
  if (!isBlank(d.owner_id) && !ownerId) {
    warnings.push("owner_id ignoré (UUID attendu).");
  }

  let metadata: Record<string, unknown> | null = null;
  if (!isBlank(d.metadata)) {
    const m = metadataSchema.safeParse(d.metadata);
    if (!m.success) {
      warnings.push(
        `metadata ignoré (${formatIssues(m.error)}). trigger attendu : ${CAMPAIGN_TRIGGERS.join(" | ")}.`
      );
    } else if (JSON.stringify(m.data).length > MAX_METADATA_BYTES) {
      warnings.push(`metadata ignoré (plus de ${MAX_METADATA_BYTES} octets).`);
    } else {
      metadata = m.data;
    }
  }

  return { ok: true, envelope: { leads: d.leads, campaignName, ownerId, metadata, warnings } };
}
