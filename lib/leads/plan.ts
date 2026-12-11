// Planification d'un import LeadGenEngine — logique PURE, sans accès base.
//
// La route lit les fiches existantes, appelle `planImport()`, puis exécute
// les écritures calculées ici. Tout ce qui décide « quelle fiche, quelles
// valeurs » est donc testable unitairement (lib/__tests__/plan.test.ts).
//
// Règles (voir workflows/import_leads.md) :
//  1. un lead se rattache d'abord par google_place_id ;
//  2. sinon par téléphone normalisé, à une fiche du MÊME ÉTABLISSEMENT
//     (même code postal + nom proche) ou à une fiche SANS google_place_id
//     (sauf codes postaux connus et différents : standard d'un réseau) ;
//  3. sinon c'est une nouvelle fiche ;
//  4. des fiches distinctes partageant un numéro reçoivent le tag
//     « Téléphone partagé » ;
//  5. fusion non destructive : un champ null/absent garde la valeur en base,
//     les tags s'unissent, owner_id n'est posé qu'à la création.

import { computeScore } from "@/lib/scoring";
import { normalizePhone } from "@/lib/phone";
import { isSameEstablishment, nameSimilarity, postalCodesConflict } from "@/lib/dedup";
import { SHARED_PHONE_TAG, hasTag, mergeTags } from "@/lib/tags";
import type { LeadCompany, LeadContact, ParsedLead } from "@/lib/leads/schema";

export const DEFAULT_SOURCE = "LeadGenEngine_Apify_GMaps";

/** Ligne `companies` telle que lue en base (select "*"). */
export type ExistingCompany = Record<string, any> & {
  id: string;
  google_place_id: string | null;
};

/** `null` et `undefined` signifient « LeadGenEngine n'a rien trouvé » :
 *  on garde alors la valeur déjà en base plutôt que de l'effacer. */
export function keep<T>(incoming: T | null | undefined, existing: T | null | undefined): T | null {
  return incoming === null || incoming === undefined ? (existing ?? null) : incoming;
}

/** Colonnes écrites sur une fiche EXISTANTE. PostgREST exige le même jeu de
 *  clés sur toutes les lignes d'un upsert. `owner_id`, `lifecycle_status`,
 *  `notes` n'y figurent pas : le travail commercial n'est jamais écrasé. */
export const UPDATE_COLUMNS = [
  "id",
  "google_place_id",
  "name",
  "category",
  "address",
  "city",
  "postal_code",
  "department",
  "phone",
  "website",
  "gbp_url",
  "lat",
  "lng",
  "is_claimed",
  "opening_hours",
  "siren",
  "siret",
  "multi_location_count",
  "rating",
  "reviews_count",
  "reviews_last_90_days",
  "last_review_date",
  "negative_reviews_count_6m",
  "owner_response_rate",
  "last_negative_review_text",
  "last_negative_review_date",
  "reviews_needed_for_next_tier",
  "local_competitor_benchmark",
  "lead_score",
  "lead_tier",
  "score_breakdown",
  "score_source",
  "score_breakdown_text",
  "recommended_angle",
  "call_script_hook",
  "ai_icebreaker",
  "tags",
  "source",
  "scraped_at",
  "batch_id",
] as const;

/** Colonnes écrites sur une NOUVELLE fiche : les mêmes + le propriétaire. */
export const INSERT_COLUMNS = [...UPDATE_COLUMNS, "owner_id"] as const;

// ---- 1. Dédoublonnage du lot ----------------------------------------------

/** Fusionne les leads d'un même place_id : le plus récent l'emporte champ par
 *  champ quand il apporte une valeur, les tags s'unissent. */
export function dedupeLeads(leads: ParsedLead[]): { leads: ParsedLead[]; warnings: string[] } {
  const byPlace = new Map<string, ParsedLead>();
  const warnings: string[] = [];
  for (const lead of leads) {
    const pid = lead.company.place_id;
    const first = byPlace.get(pid);
    if (!first) {
      byPlace.set(pid, lead);
      continue;
    }
    const merged: Record<string, unknown> = { ...first.company };
    for (const [k, v] of Object.entries(lead.company)) {
      if (k === "tags") continue;
      merged[k] = keep(v, merged[k] as unknown);
    }
    merged.tags = mergeTags(first.company.tags, lead.company.tags);
    let contact = first.contact;
    if (lead.contact) {
      const c: Record<string, unknown> = { ...(first.contact ?? {}) };
      for (const [k, v] of Object.entries(lead.contact)) c[k] = keep(v, c[k] as unknown);
      contact = c as LeadContact;
    }
    byPlace.set(pid, { index: first.index, company: merged as LeadCompany, contact });
    warnings.push(
      `Lead ${lead.index + 1} : doublon du place_id ${pid} (lead ${first.index + 1}), fusionné.`
    );
  }
  return { leads: [...byPlace.values()], warnings };
}

/** Numéros à rechercher en base : celui du payload, sinon celui de la fiche
 *  déjà rattachée par place_id (c'est le numéro qu'elle gardera). */
export function phonesForLookup(
  leads: ParsedLead[],
  existingByPlaceId: Map<string, ExistingCompany>
): string[] {
  const out = new Set<string>();
  for (const l of leads) {
    const prev = existingByPlaceId.get(l.company.place_id);
    const p = normalizePhone(l.company.phone) ?? (prev?.phone_normalized as string | null) ?? null;
    if (p) out.add(p);
  }
  return [...out];
}

// ---- 2. Construction d'une ligne -------------------------------------------

interface RowContext {
  batchId: string;
  now: string;
}

/** Fusion non destructive d'un lead dans une fiche (existante ou vide). */
export function buildCompanyRow(
  c: LeadCompany,
  prev: Record<string, any>,
  ctx: RowContext,
  warn: (msg: string) => void
): Record<string, unknown> {
  const website = keep(c.website, prev.website);
  const phone = keep(c.phone, prev.phone);
  const category = keep(c.category, prev.category);
  const rating = keep(c.rating, prev.rating);
  const reviewsCount = keep(c.reviews_count, prev.reviews_count);

  // ---- Score : LeadGenEngine décide, le CRM ne fait que compléter. ----
  const engineScored =
    c.lead_score !== null && c.lead_score !== undefined &&
    c.lead_tier !== null && c.lead_tier !== undefined;
  const partialScore =
    !engineScored &&
    ((c.lead_score !== null && c.lead_score !== undefined) ||
      (c.lead_tier !== null && c.lead_tier !== undefined));
  if (partialScore) warn("lead_score et lead_tier doivent être fournis ensemble : ignorés.");

  let leadScore: number;
  let leadTier: string;
  let breakdown: unknown;
  let scoreSource: "crm" | "engine";

  if (engineScored) {
    leadScore = c.lead_score as number;
    leadTier = c.lead_tier as string;
    scoreSource = "engine";
    // Barres du moteur si fournies ; sinon on garde les précédentes SEULEMENT
    // si elles venaient déjà du moteur pour ce même score (jamais de barres
    // incohérentes avec le score affiché).
    breakdown =
      c.score_breakdown ??
      (prev.score_source === "engine" &&
      Array.isArray(prev.score_breakdown) &&
      prev.lead_score === leadScore
        ? prev.score_breakdown
        : null);
  } else if (prev.score_source === "engine") {
    // Ré-import partiel (ex. enrichissement Passe 2) sans score : le score du
    // moteur est conservé, jamais remplacé par le barème maison.
    leadScore = prev.lead_score;
    leadTier = prev.lead_tier;
    breakdown = prev.score_breakdown ?? null;
    scoreSource = "engine";
    if (c.score_breakdown) warn("score_breakdown ignoré : lead_score et lead_tier absents.");
  } else {
    const s = computeScore({
      rating,
      reviews_count: reviewsCount,
      website,
      phone,
      category,
    });
    leadScore = s.lead_score;
    leadTier = s.lead_tier;
    breakdown = s.score_breakdown;
    scoreSource = "crm";
    if (c.score_breakdown) warn("score_breakdown ignoré : lead_score et lead_tier absents.");
  }

  return {
    google_place_id: c.place_id,
    name: c.name,
    category,
    address: keep(c.address, prev.address),
    city: keep(c.city, prev.city),
    postal_code: keep(c.postal_code, prev.postal_code),
    department: keep(c.department, prev.department),
    phone,
    website,
    gbp_url: keep(c.gbp_url ?? c.google_maps_url, prev.gbp_url),
    lat: keep(c.lat, prev.lat),
    lng: keep(c.lng, prev.lng),
    is_claimed: keep(c.is_claimed, prev.is_claimed),
    opening_hours: keep(c.opening_hours, prev.opening_hours),
    siren: keep(c.siren, prev.siren),
    siret: keep(c.siret, prev.siret),
    multi_location_count: keep(c.multi_location_count, prev.multi_location_count),
    rating,
    reviews_count: reviewsCount,
    reviews_last_90_days: keep(c.reviews_last_90_days, prev.reviews_last_90_days),
    last_review_date: keep(c.last_review_date, prev.last_review_date),
    negative_reviews_count_6m: keep(c.negative_reviews_count_6m, prev.negative_reviews_count_6m),
    owner_response_rate: keep(c.owner_response_rate, prev.owner_response_rate),
    last_negative_review_text: keep(c.last_negative_review_text, prev.last_negative_review_text),
    last_negative_review_date: keep(c.last_negative_review_date, prev.last_negative_review_date),
    reviews_needed_for_next_tier: keep(
      c.reviews_needed_for_next_tier,
      prev.reviews_needed_for_next_tier
    ),
    local_competitor_benchmark: keep(c.local_competitor_benchmark, prev.local_competitor_benchmark),
    lead_score: leadScore,
    lead_tier: leadTier,
    score_breakdown: breakdown,
    score_source: scoreSource,
    score_breakdown_text: keep(c.score_breakdown_text, prev.score_breakdown_text),
    recommended_angle: keep(c.recommended_angle, prev.recommended_angle),
    call_script_hook: keep(c.call_script_hook, prev.call_script_hook),
    ai_icebreaker: keep(c.ai_icebreaker, prev.ai_icebreaker),
    tags: mergeTags(prev.tags, c.tags),
    source: keep(c.source, prev.source) ?? DEFAULT_SOURCE,
    scraped_at: c.scraped_at ?? ctx.now,
    // L'attribution d'origine est préservée : seules les fiches sans
    // campagne sont rattachées à celle de cet appel.
    batch_id: prev.batch_id ?? ctx.batchId,
  };
}

function pickColumns(row: Record<string, unknown>, columns: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const k of columns) out[k] = row[k] ?? null;
  return out;
}

// ---- 3. Plan complet --------------------------------------------------------

export type LeadMatch = "place_id" | "phone" | "new";

export interface PlannedLead {
  lead: ParsedLead;
  companyId: string;
  match: LeadMatch;
  /** Fiche existante avant fusion (null pour une nouvelle fiche). */
  prev: ExistingCompany | null;
}

export interface ImportPlan {
  inserts: Record<string, unknown>[];
  updates: Record<string, unknown>[];
  /** Fiches existantes HORS lot qui doivent recevoir le tag de téléphone partagé. */
  tagUpdates: { id: string; tags: string[] }[];
  planned: PlannedLead[];
  stats: { inserted: number; updated: number; merged_by_phone: number; shared_phone: number };
  warnings: string[];
}

export interface PlanInput {
  leads: ParsedLead[];
  existingByPlaceId: Map<string, ExistingCompany>;
  /** Fiches existantes indexées par `phone_normalized`. */
  existingByPhone: Map<string, ExistingCompany[]>;
  ownerId: string | null;
  batchId: string;
  now: string;
  newId: () => string;
}

export function planImport(input: PlanInput): ImportPlan {
  const warnings: string[] = [];
  const claimed = new Set<string>();
  const planned: PlannedLead[] = [];

  // Passe 1 : rattachement par place_id (prioritaire sur tout le reste, pour
  // qu'aucun rattachement par téléphone ne « vole » une fiche déjà ciblée).
  const pending: ParsedLead[] = [];
  for (const lead of input.leads) {
    const prev = input.existingByPlaceId.get(lead.company.place_id);
    if (prev) {
      claimed.add(prev.id);
      planned.push({ lead, companyId: prev.id, match: "place_id", prev });
    } else {
      pending.push(lead);
    }
  }

  // Passe 2 : rattachement par téléphone normalisé, sinon création.
  for (const lead of pending) {
    const c = lead.company;
    const phone = normalizePhone(c.phone);
    const candidates = (phone ? input.existingByPhone.get(phone) ?? [] : []).filter(
      (row) => !claimed.has(row.id)
    );

    const bySimilarity = (a: ExistingCompany, b: ExistingCompany) =>
      nameSimilarity(c.name, b.name) - nameSimilarity(c.name, a.name) ||
      String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""));

    const sameEstablishment = candidates
      .filter((row) => isSameEstablishment(c, { name: row.name, postal_code: row.postal_code }))
      .sort(bySimilarity);
    const withoutPlaceId = candidates
      .filter((row) => !row.google_place_id && !postalCodesConflict(c.postal_code, row.postal_code))
      .sort(bySimilarity);

    const target = sameEstablishment[0] ?? withoutPlaceId[0] ?? null;
    if (target) {
      claimed.add(target.id);
      planned.push({ lead, companyId: target.id, match: "phone", prev: target });
      if (target.google_place_id && target.google_place_id !== c.place_id) {
        warnings.push(
          `Lead ${lead.index + 1} : même établissement que « ${target.name} » (même téléphone, code postal et nom proche) — place_id remplacé (${target.google_place_id} → ${c.place_id}).`
        );
      }
    } else {
      planned.push({ lead, companyId: input.newId(), match: "new", prev: null });
    }
  }

  // Construction des lignes.
  const ctx: RowContext = { batchId: input.batchId, now: input.now };
  const rows = new Map<string, Record<string, unknown>>();
  for (const p of planned) {
    const warn = (msg: string) => warnings.push(`Lead ${p.lead.index + 1} : ${msg}`);
    const row = buildCompanyRow(p.lead.company, p.prev ?? {}, ctx, warn);
    row.id = p.companyId;
    if (p.match === "new") row.owner_id = input.ownerId;
    rows.set(p.companyId, row);
  }

  // Téléphone partagé : au moins 2 fiches DISTINCTES avec le même numéro.
  // Univers = lignes du lot (valeurs après fusion) + fiches existantes lues
  // par téléphone et non touchées par ce lot.
  const phoneOf = new Map<string, string>();
  const outsiders = new Map<string, ExistingCompany>();
  for (const [id, row] of rows) {
    const p = normalizePhone(row.phone as string | null);
    if (p) phoneOf.set(id, p);
  }
  for (const list of input.existingByPhone.values()) {
    for (const row of list) {
      if (rows.has(row.id) || outsiders.has(row.id)) continue;
      outsiders.set(row.id, row);
      if (row.phone_normalized) phoneOf.set(row.id, row.phone_normalized);
    }
  }
  const idsByPhone = new Map<string, string[]>();
  for (const [id, p] of phoneOf) idsByPhone.set(p, [...(idsByPhone.get(p) ?? []), id]);

  let sharedInBatch = 0;
  const tagUpdates: { id: string; tags: string[] }[] = [];
  for (const ids of idsByPhone.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      const row = rows.get(id);
      if (row) {
        row.tags = mergeTags(row.tags as string[], [SHARED_PHONE_TAG]);
        sharedInBatch++;
      } else {
        const out = outsiders.get(id)!;
        if (!hasTag(out.tags, SHARED_PHONE_TAG)) {
          tagUpdates.push({ id, tags: mergeTags(out.tags, [SHARED_PHONE_TAG]) });
        }
      }
    }
  }

  const inserts: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  for (const p of planned) {
    const row = rows.get(p.companyId)!;
    if (p.match === "new") inserts.push(pickColumns(row, INSERT_COLUMNS));
    else updates.push(pickColumns(row, UPDATE_COLUMNS));
  }

  return {
    inserts,
    updates,
    tagUpdates,
    planned,
    stats: {
      inserted: inserts.length,
      updated: updates.length,
      merged_by_phone: planned.filter((p) => p.match === "phone").length,
      shared_phone: sharedInBatch,
    },
    warnings,
  };
}

// ---- 4. Contacts --------------------------------------------------------------

/** Fusion non destructive d'un contact : un champ absent garde sa valeur. */
export function buildContactPayload(
  ct: LeadContact,
  prev: Record<string, any>,
  companyId: string,
  now: string
): Record<string, unknown> {
  const email = keep(ct.email, prev.email);
  return {
    company_id: companyId,
    first_name: keep(ct.first_name, prev.first_name),
    last_name: keep(ct.last_name, prev.last_name),
    title: keep(ct.title, prev.title),
    email,
    phone: keep(ct.phone, prev.phone),
    direct_phone: keep(ct.direct_phone, prev.direct_phone),
    linkedin_url: keep(ct.linkedin_url, prev.linkedin_url),
    email_verification_status: keep(ct.email_verification_status, prev.email_verification_status),
    is_decision_maker: keep(ct.is_decision_maker, prev.is_decision_maker) ?? false,
    last_negative_review: keep(ct.last_negative_review, prev.last_negative_review),
    ai_icebreaker: keep(ct.ai_icebreaker, prev.ai_icebreaker),
    // Un contact doté d'un e-mail est un contact enrichi.
    enrichment_status: email ? "enrichi" : (prev.enrichment_status ?? "a_enrichir"),
    enriched_at: now,
  };
}

// ---- 5. Campagne ------------------------------------------------------------

/** Nom de repli : une campagne par jour (heure de Paris), réutilisée par
 *  tous les appels sans `campaign_name` de la journée. */
export function defaultCampaignName(date: Date = new Date()): string {
  const day = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
  return `LeadGenEngine — ${day}`;
}
