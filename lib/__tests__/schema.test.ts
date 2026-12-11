import { describe, expect, it } from "vitest";
import { parseEnvelope, parseLead, MAX_LEADS } from "@/lib/leads/schema";

const base = { place_id: "pid_1", name: "Salon Test" };
const lead = (company: Record<string, unknown>, contact?: unknown) => ({
  company: { ...base, ...company },
  ...(contact !== undefined ? { contact } : {}),
});

function ok(raw: unknown) {
  const r = parseLead(raw, 0);
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("Audit Passe 2 & Outreach IA : valeurs valides conservées à l'identique", () => {
  it("les 11 champs passent sans perte", () => {
    const r = ok(
      lead({
        siren: "123456789",
        siret: "12345678900012",
        reviews_last_90_days: 7,
        last_review_date: "2026-11-02",
        negative_reviews_count_6m: 3,
        owner_response_rate: 42,
        last_negative_review_text: "Service très lent le midi.",
        last_negative_review_date: "2026-10-15",
        recommended_angle: "Réponses aux avis inexistantes",
        call_script_hook: "J'ai vu vos 3 avis négatifs récents…",
        ai_icebreaker: "Votre note a perdu 0,3 point en 6 mois.",
      })
    );
    expect(r.warnings).toEqual([]);
    expect(r.lead.company).toMatchObject({
      siren: "123456789",
      siret: "12345678900012",
      reviews_last_90_days: 7,
      last_review_date: "2026-11-02",
      negative_reviews_count_6m: 3,
      owner_response_rate: 42,
      last_negative_review_text: "Service très lent le midi.",
      last_negative_review_date: "2026-10-15",
      recommended_angle: "Réponses aux avis inexistantes",
      call_script_hook: "J'ai vu vos 3 avis négatifs récents…",
      ai_icebreaker: "Votre note a perdu 0,3 point en 6 mois.",
    });
  });
});

describe("Audit Passe 2 : formats tolérés au lieu d'un rejet", () => {
  it("chaîne vide = absent (null), jamais 0 ni \"\", sans avertissement", () => {
    const r = ok(
      lead({
        siren: "",
        reviews_last_90_days: "",
        owner_response_rate: "",
        recommended_angle: "",
        last_review_date: "",
        category: "   ",
      })
    );
    expect(r.warnings).toEqual([]);
    for (const k of [
      "siren",
      "reviews_last_90_days",
      "owner_response_rate",
      "recommended_angle",
      "last_review_date",
      "category",
    ]) {
      expect((r.lead.company as any)[k]).toBeNull();
    }
  });

  it("nombres en chaîne, virgule décimale, %, arrondis", () => {
    const r = ok(
      lead({
        reviews_last_90_days: "12",
        negative_reviews_count_6m: 2.6,
        owner_response_rate: "85,7 %",
        rating: "4,3",
        reviews_count: "37.0",
        lead_score: 72.5,
      })
    );
    expect(r.lead.company).toMatchObject({
      reviews_last_90_days: 12,
      negative_reviews_count_6m: 3,
      owner_response_rate: 86,
      rating: 4.3,
      reviews_count: 37,
      lead_score: 73,
    });
  });

  it("SIREN / SIRET numériques ou formatés", () => {
    const r = ok(lead({ siren: 552081317, siret: "552 081 317 00011" }));
    expect(r.lead.company.siren).toBe("552081317");
    expect(r.lead.company.siret).toBe("55208131700011");
  });

  it("valeurs invalides : champ ignoré (null) + avertissement, lead conservé", () => {
    const r = ok(
      lead({
        siren: "12345",
        last_review_date: "il y a 2 semaines",
        last_negative_review_date: "2026-02-30",
        owner_response_rate: 140,
        reviews_last_90_days: "beaucoup",
      })
    );
    expect(r.lead.company.siren).toBeNull();
    expect(r.lead.company.last_review_date).toBeNull();
    expect(r.lead.company.last_negative_review_date).toBeNull();
    expect(r.lead.company.owner_response_rate).toBeNull();
    expect(r.lead.company.reviews_last_90_days).toBeNull();
    expect(r.warnings).toHaveLength(5);
    expect(r.warnings[0]).toMatch(/^Lead 1 : company\.siren ignoré/);
  });

  it("dates ISO avec heure → date seule, scraped_at normalisé", () => {
    const r = ok(
      lead({ last_review_date: "2026-11-02T23:30:00-05:00", scraped_at: "2026-12-01T10:00:00Z" })
    );
    expect(r.lead.company.last_review_date).toBe("2026-11-02");
    expect(r.lead.company.scraped_at).toBe("2026-12-01T10:00:00.000Z");
  });

  it("texte trop long : tronqué (5000) + avertissement", () => {
    const r = ok(lead({ last_negative_review_text: "a".repeat(6000) }));
    expect(r.lead.company.last_negative_review_text).toHaveLength(5000);
    expect(r.warnings[0]).toMatch(/tronqué à 5000/);
  });

  it("booléens : \"false\" vaut false (piège de z.coerce.boolean)", () => {
    expect(ok(lead({ is_claimed: "false" })).lead.company.is_claimed).toBe(false);
    expect(ok(lead({ is_claimed: "true" })).lead.company.is_claimed).toBe(true);
    expect(ok(lead({ is_claimed: 0 })).lead.company.is_claimed).toBe(false);
    expect(ok(lead({ is_claimed: false })).lead.company.is_claimed).toBe(false);
    expect(ok(lead({ is_claimed: "peut-être" })).lead.company.is_claimed).toBeNull();
  });

  it("horaires au format tableau Apify", () => {
    const r = ok(
      lead({
        opening_hours: [
          { day: "Lundi", hours: "9h-19h" },
          { day: "Mardi", hours: ["9h-12h", "14h-19h"] },
        ],
      })
    );
    expect(r.lead.company.opening_hours).toEqual({ Lundi: "9h-19h", Mardi: "9h-12h, 14h-19h" });
  });

  it("benchmark : clés inconnues conservées", () => {
    const r = ok(
      lead({ local_competitor_benchmark: { avg_rating: "4,6", radius_km: 2, top_3: [] } })
    );
    expect(r.lead.company.local_competitor_benchmark).toEqual({
      avg_rating: 4.6,
      radius_km: 2,
      top_3: [],
    });
  });

  it("tags et score_breakdown", () => {
    const r = ok(
      lead({
        tags: ["Sponsorisé", "sponsorisé", "  Planity "],
        score_breakdown: [
          { label: "Avis négatifs", score: 18, max: 25 },
          { label: "Invalide", score: "x", max: 5 },
        ],
        lead_score: 72,
        lead_tier: "b",
      })
    );
    expect(r.lead.company.tags).toEqual(["Sponsorisé", "Planity"]);
    expect(r.lead.company.score_breakdown).toEqual([{ label: "Avis négatifs", score: 18, max: 25 }]);
    expect(r.lead.company.lead_tier).toBe("B");
    expect(r.warnings.some((w) => /1 barre\(s\) invalide/.test(w))).toBe(true);
  });

  it("contact : e-mail invalide ignoré, le contact reste", () => {
    const r = ok(lead({}, { first_name: "Julie", email: "pas-un-email", is_decision_maker: "oui" }));
    expect(r.lead.contact).toMatchObject({ first_name: "Julie", email: null, is_decision_maker: true });
    expect(r.warnings.some((w) => /contact\.email ignoré/.test(w))).toBe(true);
  });
});

describe("Rejets : uniquement place_id et name", () => {
  it("place_id ou name manquant / vide → lead rejeté avec le chemin", () => {
    const a = parseLead({ company: { name: "X" } }, 2);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error).toMatch(/^Lead 3 : place_id/);
    const b = parseLead({ company: { place_id: "p", name: "  " } }, 0);
    expect(b.ok).toBe(false);
    expect(parseLead("texte", 0).ok).toBe(false);
  });
});

describe("parseEnvelope", () => {
  it("ancien format : tableau racine", () => {
    const r = parseEnvelope([lead({})]);
    expect(r.ok && r.envelope.campaignName).toBeNull();
  });

  it("nouveau format complet", () => {
    const r = parseEnvelope({
      leads: [lead({})],
      campaign_name: "  Coiffeurs Lyon  ",
      owner_id: "6F9619FF-8B86-4D01-B42D-00C04FC964FF",
      metadata: { trigger: "client_form", query: "coiffeur", location: "Lyon", form_id: 12 },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.envelope.campaignName).toBe("Coiffeurs Lyon");
    expect(r.envelope.ownerId).toBe("6f9619ff-8b86-4d01-b42d-00c04fc964ff");
    expect(r.envelope.metadata).toEqual({
      trigger: "client_form",
      query: "coiffeur",
      location: "Lyon",
      form_id: 12,
    });
    expect(r.envelope.warnings).toEqual([]);
  });

  it("owner_id / metadata invalides : ignorés avec avertissement, pas de rejet", () => {
    const r = parseEnvelope({ leads: [lead({})], owner_id: "42", metadata: { trigger: "cron" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.envelope.ownerId).toBeNull();
    expect(r.envelope.metadata).toBeNull();
    expect(r.envelope.warnings).toHaveLength(2);
  });

  it("vide ou trop gros → rejet", () => {
    expect(parseEnvelope([]).ok).toBe(false);
    expect(parseEnvelope({ leads: [] }).ok).toBe(false);
    expect(parseEnvelope(new Array(MAX_LEADS + 1).fill(lead({}))).ok).toBe(false);
    expect(parseEnvelope("x").ok).toBe(false);
  });
});
