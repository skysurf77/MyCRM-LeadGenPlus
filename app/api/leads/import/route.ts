// Ingestion machine-to-machine des leads produits par LeadGenEngine.
// Authentification par clé d'API (header `x-api-key`) : cette route n'a pas
// de session utilisateur, contrairement à /api/import qui sert la modale.
// `/api` est hors du matcher du proxy : l'auth est donc faite ici.
//
// Cette route n'est qu'une ORCHESTRATION : la validation est dans
// lib/leads/schema.ts, le rapprochement et la fusion dans lib/leads/plan.ts
// (logique pure, testée unitairement). Contrat complet :
// workflows/import_leads.md, « Voie 3 ».
import { createHash, randomUUID, timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseEnvelope, parseLead, type ParsedLead } from "@/lib/leads/schema";
import {
  buildContactPayload,
  dedupeLeads,
  defaultCampaignName,
  phonesForLookup,
  planImport,
  type ExistingCompany,
} from "@/lib/leads/plan";

export const runtime = "nodejs";

// ---- Rate limiting en mémoire (checklist secure.md) ----------------------
// En mémoire du process : remise à zéro à chaque redémarrage. Suffisant pour
// un moteur de scraping unique.
const RATE_MAX = Number(process.env.LEADGEN_RATE_LIMIT_MAX ?? 60);
const RATE_WINDOW = Number(process.env.LEADGEN_RATE_LIMIT_WINDOW_SECONDS ?? 600) * 1000;
const hits = new Map<string, { count: number; resetAt: number }>();

function rateLimit(key: string) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || now > entry.resetAt) {
    hits.set(key, { count: 1, resetAt: now + RATE_WINDOW });
    return { ok: true, remaining: RATE_MAX - 1 };
  }
  entry.count++;
  return { ok: entry.count <= RATE_MAX, remaining: Math.max(0, RATE_MAX - entry.count) };
}

/** Comparaison à durée constante : empêche de deviner la clé octet par octet.
 *  Les deux valeurs sont hachées d'abord pour égaliser les longueurs, car
 *  `timingSafeEqual` lève une exception sur des tampons de tailles différentes. */
function sameKey(provided: string, expected: string): boolean {
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Taille des listes `in.(…)` : 500 place_id dans une seule URL (~15 Ko)
 *  risquent un refus (414) en amont de PostgREST. */
const IN_CHUNK = 100;
/** Plafond des avertissements renvoyés (un lot de 500 leads peut en produire beaucoup). */
const MAX_WARNINGS = 200;

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

type Admin = ReturnType<typeof createAdminClient>;

/** Lecture `select *` filtrée par `in`, découpée en paquets. */
async function selectIn(
  admin: Admin,
  column: string,
  values: string[]
): Promise<{ rows: ExistingCompany[]; error: string | null }> {
  const rows: ExistingCompany[] = [];
  for (const part of chunks(values, IN_CHUNK)) {
    const { data, error } = await admin.from("companies").select("*").in(column, part);
    if (error) return { rows, error: error.message };
    rows.push(...((data ?? []) as ExistingCompany[]));
  }
  return { rows, error: null };
}

function fail(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status });
}

export async function POST(request: NextRequest) {
  // 1. Authentification par clé d'API — fail-closed si la clé n'est pas
  //    configurée côté serveur : on refuse plutôt que de laisser passer.
  const expected = process.env.LEADGEN_API_KEY;
  if (!expected) return fail(503, "Ingestion indisponible : service non configuré.");

  const provided = request.headers.get("x-api-key");
  if (!provided || !sameKey(provided, expected)) return fail(401, "Non autorisé.");

  // 2. Rate limiting (clé = empreinte de la clé d'API, jamais la clé en clair)
  const rl = rateLimit(createHash("sha256").update(provided).digest("hex"));
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Trop de requêtes. Réessayez plus tard." },
      {
        status: 429,
        headers: { "X-RateLimit-Limit": String(RATE_MAX), "X-RateLimit-Remaining": "0" },
      }
    );
  }

  // 3. Validation : l'enveloppe, puis chaque lead indépendamment. Un lead
  //    invalide est écarté sans faire échouer les autres.
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Requête invalide : JSON illisible.");
  }

  const env = parseEnvelope(body);
  if (!env.ok) return fail(400, env.error);

  const errors: string[] = [];
  const warnings: string[] = [...env.envelope.warnings];
  const parsedLeads: ParsedLead[] = [];
  env.envelope.leads.forEach((raw, i) => {
    const r = parseLead(raw, i);
    if (r.ok) {
      parsedLeads.push(r.lead);
      warnings.push(...r.warnings);
    } else {
      errors.push(r.error);
    }
  });
  const rejected = errors.length;

  if (parsedLeads.length === 0) {
    return fail(400, "Aucun lead exploitable (place_id et name sont requis).", {
      errors,
      warnings,
    });
  }

  // 4. Dédoublonnage du lot sur place_id (fusion, pas rejet).
  const deduped = dedupeLeads(parsedLeads);
  const leads = deduped.leads;
  warnings.push(...deduped.warnings);

  const admin = createAdminClient();

  // 5. Fiches existantes : par place_id, puis par téléphone normalisé.
  const byPlace = await selectIn(
    admin,
    "google_place_id",
    leads.map((l) => l.company.place_id)
  );
  if (byPlace.error) return fail(500, `Erreur de lecture en base : ${byPlace.error}`);
  const existingByPlaceId = new Map<string, ExistingCompany>(
    byPlace.rows.map((r) => [r.google_place_id as string, r])
  );

  const byPhone = await selectIn(
    admin,
    "phone_normalized",
    phonesForLookup(leads, existingByPlaceId)
  );
  if (byPhone.error) return fail(500, `Erreur de lecture en base : ${byPhone.error}`);
  const existingByPhone = new Map<string, ExistingCompany[]>();
  for (const r of byPhone.rows) {
    const p = r.phone_normalized as string;
    existingByPhone.set(p, [...(existingByPhone.get(p) ?? []), r]);
  }

  // 6. Propriétaire : doit exister, sinon la clé étrangère ferait échouer
  //    tout l'insert. Inconnu → ignoré (avertissement).
  let ownerId = env.envelope.ownerId;
  if (ownerId) {
    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("id", ownerId)
      .maybeSingle();
    if (!profile) {
      warnings.push(`owner_id ${ownerId} ignoré : aucun profil correspondant.`);
      ownerId = null;
    }
  }

  // 7. Campagne : réutilisée si une campagne porte déjà ce nom. `imported_by`
  //    (= owner_id) et les métadonnées initiales ne sont posés qu'à la création.
  const campaignName = env.envelope.campaignName ?? defaultCampaignName();
  const incomingMeta = env.envelope.metadata;
  const { data: found, error: findErr } = await admin
    .from("scrape_batches")
    .select("id, metadata")
    .eq("name", campaignName)
    .order("imported_at", { ascending: false })
    .limit(1);
  if (findErr) return fail(500, `Erreur de lecture des campagnes : ${findErr.message}`);

  let campaignId: string;
  const campaignReused = (found ?? []).length > 0;
  if (campaignReused) {
    const existing = found![0] as { id: string; metadata: Record<string, unknown> | null };
    campaignId = existing.id;
    if (incomingMeta) {
      const { error: metaErr } = await admin
        .from("scrape_batches")
        .update({ metadata: { ...(existing.metadata ?? {}), ...incomingMeta } })
        .eq("id", campaignId);
      if (metaErr) warnings.push(`Métadonnées de campagne non mises à jour : ${metaErr.message}`);
    }
  } else {
    const { data: created, error: createErr } = await admin
      .from("scrape_batches")
      .insert({
        name: campaignName,
        source: "google_maps",
        rows_count: 0,
        imported_by: ownerId,
        metadata: incomingMeta,
      })
      .select("id")
      .single();
    if (createErr || !created) {
      return fail(500, `Erreur de création de la campagne : ${createErr?.message ?? "vide"}`);
    }
    campaignId = created.id;
  }

  // 8. Plan : rapprochement, fusion non destructive, tags, score.
  const now = new Date().toISOString();
  const plan = planImport({
    leads,
    existingByPlaceId,
    existingByPhone,
    ownerId,
    batchId: campaignId,
    now,
    newId: randomUUID,
  });
  warnings.push(...plan.warnings);

  // 9. Écritures. Les fiches existantes d'abord (une fiche rattachée par
  //    téléphone y reçoit son place_id), puis les nouvelles.
  //    Upsert sur `id` : les colonnes du travail commercial (owner_id,
  //    lifecycle_status, notes) ne figurent pas dans les lignes, donc jamais
  //    écrasées. `phone_normalized` est calculé par le trigger de 0005.
  if (plan.updates.length) {
    const { error } = await admin
      .from("companies")
      .upsert(plan.updates, { onConflict: "id", ignoreDuplicates: false });
    if (error) {
      return fail(500, `Erreur d'écriture des fiches existantes : ${error.message}`, {
        errors,
      });
    }
  }
  if (plan.inserts.length) {
    const { error } = await admin.from("companies").insert(plan.inserts);
    if (error) {
      return fail(500, `Erreur de création des nouvelles fiches : ${error.message}`, {
        errors,
        updated: plan.stats.updated,
      });
    }
  }

  // Tag « Téléphone partagé » sur les fiches existantes hors lot.
  for (const t of plan.tagUpdates) {
    const { error } = await admin.from("companies").update({ tags: t.tags }).eq("id", t.id);
    if (error) warnings.push(`Tag de téléphone partagé non posé sur ${t.id} : ${error.message}`);
  }

  // Effectif réel de la campagne (juste aussi en cas de réutilisation).
  const { count } = await admin
    .from("companies")
    .select("id", { count: "exact", head: true })
    .eq("batch_id", campaignId);
  if (count !== null) {
    await admin.from("scrape_batches").update({ rows_count: count }).eq("id", campaignId);
  }

  // 10. Contacts rattachés
  //
  // /!\ Pas d'upsert PostgREST ici. L'index unique de 0004 est PARTIEL
  //     (`where email is not null`) : Postgres refuse de l'inférer comme cible
  //     de `ON CONFLICT (company_id, email)` (erreur 42P10). On fait un select
  //     puis un update ou un insert explicite. Fusion non destructive : un
  //     champ absent garde sa valeur.
  let contactsInserted = 0;
  let contactsUpdated = 0;

  const companyIdByPlaceId = new Map<string, string>(
    plan.planned.map((p) => [p.lead.company.place_id, p.companyId])
  );
  const withContact = leads.filter(
    (l) => l.contact && (l.contact.email || l.contact.first_name || l.contact.last_name)
  );

  const emailKeyOf = (companyId: string, email: string) => `${companyId}|${email.toLowerCase()}`;
  const nameKeyOf = (companyId: string, first?: string | null, last?: string | null) => {
    const n = `${first ?? ""} ${last ?? ""}`.trim().toLowerCase();
    return n ? `${companyId}|${n}` : null;
  };

  if (withContact.length > 0) {
    const companyIds = [
      ...new Set(withContact.map((l) => companyIdByPlaceId.get(l.company.place_id)!)),
    ];
    const existingContacts: Record<string, any>[] = [];
    let readErr: string | null = null;
    for (const part of chunks(companyIds, IN_CHUNK)) {
      const { data, error } = await admin.from("contacts").select("*").in("company_id", part);
      if (error) {
        readErr = error.message;
        break;
      }
      existingContacts.push(...(data ?? []));
    }

    if (readErr) {
      errors.push(`Contacts non traités : lecture impossible (${readErr}).`);
    } else {
      const byId = new Map<string, Record<string, any>>();
      const byEmail = new Map<string, string>();
      const byName = new Map<string, string>();
      for (const ec of existingContacts) {
        byId.set(ec.id, ec);
        if (ec.email) byEmail.set(emailKeyOf(ec.company_id, String(ec.email)), ec.id);
        const nk = nameKeyOf(ec.company_id, ec.first_name, ec.last_name);
        if (nk && !byName.has(nk)) byName.set(nk, ec.id);
      }

      for (const lead of withContact) {
        const companyId = companyIdByPlaceId.get(lead.company.place_id)!;
        const ct = lead.contact!;

        // Identification : l'e-mail d'abord, le nom en repli.
        const ek = ct.email ? emailKeyOf(companyId, ct.email) : null;
        const nk = nameKeyOf(companyId, ct.first_name, ct.last_name);
        const existingId =
          (ek ? byEmail.get(ek) : undefined) ?? (nk ? byName.get(nk) : undefined) ?? null;
        const prev = existingId ? byId.get(existingId) ?? {} : {};
        const payload = buildContactPayload(ct, prev, companyId, now);

        if (existingId) {
          const { error: uErr } = await admin
            .from("contacts")
            .update(payload)
            .eq("id", existingId);
          if (uErr) {
            errors.push(`Contact de ${lead.company.name} non mis à jour : ${uErr.message}`);
          } else {
            contactsUpdated++;
            byId.set(existingId, { ...prev, ...payload, id: existingId });
            if (ek) byEmail.set(ek, existingId);
          }
          continue;
        }

        const { data: created, error: iErr } = await admin
          .from("contacts")
          .insert(payload)
          .select("*")
          .single();
        if (iErr || !created) {
          errors.push(
            `Contact de ${lead.company.name} non enregistré : ${iErr?.message ?? "insertion vide"}`
          );
          continue;
        }
        contactsInserted++;
        byId.set(created.id, created);
        if (ek) byEmail.set(ek, created.id);
        if (nk && !byName.has(nk)) byName.set(nk, created.id);
      }
    }
  }

  const shownWarnings =
    warnings.length > MAX_WARNINGS
      ? [...warnings.slice(0, MAX_WARNINGS), `… et ${warnings.length - MAX_WARNINGS} autre(s).`]
      : warnings;

  return NextResponse.json({
    inserted: plan.stats.inserted,
    updated: plan.stats.updated,
    merged_by_phone: plan.stats.merged_by_phone,
    shared_phone: plan.stats.shared_phone,
    skipped: rejected,
    errors,
    warnings: shownWarnings,
    contacts_inserted: contactsInserted,
    contacts_updated: contactsUpdated,
    batchName: campaignName,
    campaign_id: campaignId,
    campaign_reused: campaignReused,
  });
}
