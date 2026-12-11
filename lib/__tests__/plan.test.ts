import { describe, expect, it } from "vitest";
import { parseLead, type ParsedLead } from "@/lib/leads/schema";
import {
  buildContactPayload,
  dedupeLeads,
  defaultCampaignName,
  phonesForLookup,
  planImport,
  UPDATE_COLUMNS,
  type ExistingCompany,
  type PlanInput,
} from "@/lib/leads/plan";
import { SHARED_PHONE_TAG } from "@/lib/tags";

function leads(...companies: Record<string, unknown>[]): ParsedLead[] {
  return companies.map((c, i) => {
    const r = parseLead({ company: c }, i);
    if (!r.ok) throw new Error(r.error);
    return r.lead;
  });
}

function existing(row: Partial<ExistingCompany> & { id: string }): ExistingCompany {
  return {
    google_place_id: null,
    name: "Fiche",
    postal_code: null,
    phone: null,
    phone_normalized: null,
    tags: [],
    score_source: "crm",
    lead_score: 50,
    lead_tier: "B",
    score_breakdown: null,
    owner_id: null,
    batch_id: "old-batch",
    created_at: "2026-01-01T00:00:00Z",
    ...row,
  } as ExistingCompany;
}

let seq = 0;
function input(p: Partial<PlanInput> & { leads: ParsedLead[] }): PlanInput {
  const byPhone = new Map<string, ExistingCompany[]>();
  return {
    existingByPlaceId: new Map(),
    existingByPhone: byPhone,
    ownerId: null,
    batchId: "batch-new",
    now: "2026-12-11T10:00:00.000Z",
    newId: () => `new-${++seq}`,
    ...p,
  };
}

function indexByPhone(rows: ExistingCompany[]) {
  const m = new Map<string, ExistingCompany[]>();
  for (const r of rows) {
    if (!r.phone_normalized) continue;
    m.set(r.phone_normalized, [...(m.get(r.phone_normalized) ?? []), r]);
  }
  return m;
}

describe("rattachement par google_place_id", () => {
  it("met à jour la fiche, sans toucher owner_id / lifecycle / notes", () => {
    const prev = existing({ id: "c1", google_place_id: "p1", owner_id: "u-old", notes: "x" });
    const plan = planImport(
      input({
        leads: leads({ place_id: "p1", name: "Salon" }),
        existingByPlaceId: new Map([["p1", prev]]),
        ownerId: "u-new",
      })
    );
    expect(plan.stats).toMatchObject({ inserted: 0, updated: 1 });
    const row = plan.updates[0];
    expect(Object.keys(row).sort()).toEqual([...UPDATE_COLUMNS].sort());
    expect(row).not.toHaveProperty("owner_id");
    expect(row).not.toHaveProperty("lifecycle_status");
    expect(row).not.toHaveProperty("notes");
    expect(row.batch_id).toBe("old-batch");
  });

  it("fusion keep() : un champ null/absent ne remplace jamais la valeur en base", () => {
    const prev = existing({
      id: "c1",
      google_place_id: "p1",
      siren: "123456789",
      recommended_angle: "Angle existant",
      last_review_date: "2026-10-01",
      tags: ["Planity"],
    });
    const plan = planImport(
      input({
        leads: leads({
          place_id: "p1",
          name: "Salon",
          siren: null,
          recommended_angle: "",
          tags: ["Sponsorisé"],
          call_script_hook: "Nouvelle accroche",
        }),
        existingByPlaceId: new Map([["p1", prev]]),
      })
    );
    expect(plan.updates[0]).toMatchObject({
      siren: "123456789",
      recommended_angle: "Angle existant",
      last_review_date: "2026-10-01",
      call_script_hook: "Nouvelle accroche",
      tags: ["Planity", "Sponsorisé"],
    });
  });
});

describe("création", () => {
  it("owner_id et campagne posés uniquement à la création", () => {
    const plan = planImport(
      input({ leads: leads({ place_id: "p9", name: "Nouveau" }), ownerId: "u-1" })
    );
    expect(plan.inserts[0]).toMatchObject({
      google_place_id: "p9",
      owner_id: "u-1",
      batch_id: "batch-new",
      tags: [],
      score_source: "crm",
      source: "LeadGenEngine_Apify_GMaps",
    });
  });
});

describe("score", () => {
  it("score moteur + barres génériques", () => {
    const plan = planImport(
      input({
        leads: leads({
          place_id: "p1",
          name: "X",
          lead_score: 72,
          lead_tier: "B",
          score_breakdown: [{ label: "Avis négatifs", score: 18, max: 25 }],
        }),
      })
    );
    expect(plan.inserts[0]).toMatchObject({
      lead_score: 72,
      lead_tier: "B",
      score_source: "engine",
      score_breakdown: [{ label: "Avis négatifs", score: 18, max: 25 }],
    });
  });

  it("ré-import partiel sans score : le score moteur est conservé", () => {
    const bars = [{ label: "Critère moteur", score: 10, max: 20 }];
    const prev = existing({
      id: "c1",
      google_place_id: "p1",
      score_source: "engine",
      lead_score: 81,
      lead_tier: "A",
      score_breakdown: bars,
    });
    const plan = planImport(
      input({
        leads: leads({ place_id: "p1", name: "X", rating: 4.9, reviews_count: 400 }),
        existingByPlaceId: new Map([["p1", prev]]),
      })
    );
    expect(plan.updates[0]).toMatchObject({
      lead_score: 81,
      lead_tier: "A",
      score_source: "engine",
      score_breakdown: bars,
    });
  });

  it("nouveau score moteur sans barres : les anciennes barres ne restent que si le score est identique", () => {
    const bars = [{ label: "Critère", score: 10, max: 20 }];
    const prev = existing({
      id: "c1",
      google_place_id: "p1",
      score_source: "engine",
      lead_score: 81,
      lead_tier: "A",
      score_breakdown: bars,
    });
    const same = planImport(
      input({
        leads: leads({ place_id: "p1", name: "X", lead_score: 81, lead_tier: "A" }),
        existingByPlaceId: new Map([["p1", prev]]),
      })
    );
    expect(same.updates[0].score_breakdown).toEqual(bars);
    const changed = planImport(
      input({
        leads: leads({ place_id: "p1", name: "X", lead_score: 60, lead_tier: "B" }),
        existingByPlaceId: new Map([["p1", prev]]),
      })
    );
    expect(changed.updates[0].score_breakdown).toBeNull();
  });

  it("barres sans score : ignorées, barème CRM, avertissement", () => {
    const plan = planImport(
      input({
        leads: leads({
          place_id: "p1",
          name: "X",
          phone: "01 23 45 67 89",
          score_breakdown: [{ label: "A", score: 1, max: 2 }],
        }),
      })
    );
    expect(plan.inserts[0].score_source).toBe("crm");
    expect(plan.inserts[0].score_breakdown).toHaveProperty("rating");
    expect(plan.warnings.some((w) => /score_breakdown ignoré/.test(w))).toBe(true);
  });
});

describe("rattachement par téléphone normalisé", () => {
  it("fiche existante SANS place_id → fusion + place_id associé", () => {
    const csv = existing({
      id: "c-csv",
      name: "Le Petit Bouchon",
      postal_code: "69002",
      phone: "04 78 00 11 22",
      phone_normalized: "+33478001122",
      notes: "Rappeler lundi",
    });
    const plan = planImport(
      input({
        leads: leads({
          place_id: "p-new",
          name: "Le Petit Bouchon",
          postal_code: "69002",
          phone: "+33 4 78 00 11 22",
        }),
        existingByPhone: indexByPhone([csv]),
      })
    );
    expect(plan.stats).toMatchObject({ inserted: 0, updated: 1, merged_by_phone: 1, shared_phone: 0 });
    expect(plan.updates[0]).toMatchObject({ id: "c-csv", google_place_id: "p-new" });
    expect(plan.planned[0]).toMatchObject({ companyId: "c-csv", match: "phone" });
  });

  it("autre place_id mais même établissement (CP + nom proche) → fusion, place_id remplacé", () => {
    const old = existing({
      id: "c1",
      google_place_id: "p-old",
      name: "Boulangerie Saint-Michel",
      postal_code: "33000",
      phone: "05 56 00 33 44",
      phone_normalized: "+33556003344",
    });
    const plan = planImport(
      input({
        leads: leads({
          place_id: "p-new",
          name: "Boulangerie St Michel",
          postal_code: "33000",
          phone: "0556003344",
        }),
        existingByPhone: indexByPhone([old]),
      })
    );
    expect(plan.updates[0]).toMatchObject({ id: "c1", google_place_id: "p-new" });
    expect(plan.warnings.some((w) => /place_id remplacé/.test(w))).toBe(true);
  });

  it("autre établissement du réseau (autre place_id) → nouvelle fiche + tag sur LES DEUX", () => {
    const branch = existing({
      id: "c-branch",
      google_place_id: "p-a",
      name: "Salon Réseau Lyon 2",
      postal_code: "69002",
      phone: "09 70 00 00 00",
      phone_normalized: "+33970000000",
      tags: ["Réseau"],
    });
    const plan = planImport(
      input({
        leads: leads({
          place_id: "p-b",
          name: "Salon Réseau Lyon 3",
          postal_code: "69003",
          phone: "09 70 00 00 00",
        }),
        existingByPhone: indexByPhone([branch]),
      })
    );
    expect(plan.stats).toMatchObject({ inserted: 1, updated: 0, shared_phone: 1 });
    expect(plan.inserts[0].tags).toEqual([SHARED_PHONE_TAG]);
    expect(plan.tagUpdates).toEqual([{ id: "c-branch", tags: ["Réseau", SHARED_PHONE_TAG] }]);
  });

  it("fiche sans place_id mais code postal différent (standard d'un réseau) → pas de fusion", () => {
    const csv = existing({
      id: "c-csv",
      name: "Salon Réseau",
      postal_code: "69002",
      phone_normalized: "+33970000000",
      phone: "0970000000",
    });
    const plan = planImport(
      input({
        leads: leads({ place_id: "p-b", name: "Salon Réseau", postal_code: "75011", phone: "0970000000" }),
        existingByPhone: indexByPhone([csv]),
      })
    );
    expect(plan.stats).toMatchObject({ inserted: 1, merged_by_phone: 0 });
    expect(plan.tagUpdates.map((t) => t.id)).toEqual(["c-csv"]);
  });

  it("deux leads du lot visent la même fiche : un seul la réclame", () => {
    const csv = existing({
      id: "c-csv",
      name: "Pizzeria Bella",
      phone: "0491000000",
      phone_normalized: "+33491000000",
    });
    const plan = planImport(
      input({
        leads: leads(
          { place_id: "p1", name: "Pizzeria Bella", phone: "04 91 00 00 00" },
          { place_id: "p2", name: "Pizzeria Bella 2", phone: "04 91 00 00 00" }
        ),
        existingByPhone: indexByPhone([csv]),
      })
    );
    expect(plan.updates.map((u) => u.id)).toEqual(["c-csv"]);
    expect(plan.inserts).toHaveLength(1);
    const ids = [...plan.updates, ...plan.inserts].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Les deux fiches partagent le numéro : taguées toutes les deux.
    expect(plan.updates[0].tags).toContain(SHARED_PHONE_TAG);
    expect(plan.inserts[0].tags).toContain(SHARED_PHONE_TAG);
  });

  it("un rattachement par place_id est prioritaire sur un rattachement par téléphone", () => {
    const target = existing({
      id: "c1",
      google_place_id: "p1",
      phone: "0100000000",
      phone_normalized: "+33100000000",
    });
    const plan = planImport(
      input({
        leads: leads(
          { place_id: "p2", name: "Fiche", phone: "0100000000" },
          { place_id: "p1", name: "Fiche", phone: "0100000000" }
        ),
        existingByPlaceId: new Map([["p1", target]]),
        existingByPhone: indexByPhone([target]),
      })
    );
    expect(plan.planned.find((p) => p.lead.company.place_id === "p1")?.companyId).toBe("c1");
    expect(plan.planned.find((p) => p.lead.company.place_id === "p2")?.match).toBe("new");
  });
});

describe("dédoublonnage du lot", () => {
  it("même place_id : fusion (le plus récent gagne quand il apporte une valeur)", () => {
    const { leads: out, warnings } = dedupeLeads(
      leads(
        { place_id: "p1", name: "A", siren: "123456789", tags: ["x"] },
        { place_id: "p1", name: "A bis", siren: null, city: "Lyon", tags: ["y"] }
      )
    );
    expect(out).toHaveLength(1);
    expect(out[0].company).toMatchObject({
      name: "A bis",
      siren: "123456789",
      city: "Lyon",
      tags: ["x", "y"],
    });
    expect(warnings).toHaveLength(1);
  });

  it("numéros à rechercher : celui du lead, sinon celui de la fiche existante", () => {
    const prev = existing({ id: "c1", google_place_id: "p1", phone_normalized: "+33100000000" });
    expect(
      phonesForLookup(
        leads({ place_id: "p1", name: "A" }, { place_id: "p2", name: "B", phone: "0200000000" }),
        new Map([["p1", prev]])
      ).sort()
    ).toEqual(["+33100000000", "+33200000000"]);
  });
});

describe("contacts", () => {
  it("fusion keep() : les champs absents ne sont pas effacés", () => {
    const prev = {
      first_name: "Julie",
      title: "Gérante",
      linkedin_url: "https://linkedin.example/julie",
      is_decision_maker: true,
      enrichment_status: "en_cours",
      email: null,
    };
    const payload = buildContactPayload(
      { first_name: "Julie", email: null } as any,
      prev,
      "c1",
      "2026-12-11T10:00:00.000Z"
    );
    expect(payload).toMatchObject({
      title: "Gérante",
      linkedin_url: "https://linkedin.example/julie",
      is_decision_maker: true,
      enrichment_status: "en_cours",
    });
  });
});

describe("campagne", () => {
  it("nom de repli : une campagne par jour, heure de Paris", () => {
    // 23h30 UTC le 11/12 = 00h30 le 12/12 à Paris.
    expect(defaultCampaignName(new Date("2026-12-11T23:30:00Z"))).toBe(
      "LeadGenEngine — 12/12/2026"
    );
    expect(defaultCampaignName(new Date("2026-12-11T10:00:00Z"))).toBe(
      "LeadGenEngine — 11/12/2026"
    );
  });
});
