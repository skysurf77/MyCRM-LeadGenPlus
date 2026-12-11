"""
test_leads_import.py — Test d'intégration de POST /api/leads/import.

Couche WAT (Tools). Envoie des lots de test au CRM (serveur Next lancé), puis
vérifie le résultat directement en base avec la clé service role, et nettoie.

Toutes les données créées sont préfixées (place_id « test_lge_<run>_… »,
noms et campagnes « TEST_LGE <run> … ») et supprimées à la fin, même en cas
d'échec. Les téléphones utilisent la plage 01 99 00 xx xx, réservée par
l'ARCEP aux œuvres de fiction : aucune collision avec un vrai commerce.

Prérequis :
  - migration supabase/migrations/0005_engine_driven.sql exécutée ;
  - serveur lancé (npm run dev, ou l'instance à tester) ;
  - .env / .env.local : NEXT_PUBLIC_SUPABASE_URL (ou SUPABASE_URL),
    SUPABASE_SERVICE_ROLE_KEY et LEADGEN_API_KEY (celle du serveur testé).

Usage :
    python tools/test_leads_import.py
    python tools/test_leads_import.py --base-url https://crm.example.fr
    python tools/test_leads_import.py --keep     # ne nettoie pas (inspection)

Code de sortie : 0 si tout passe, 1 sinon.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import urllib.error
import urllib.request
from typing import Any

from supabase_client import ROOT, SupabaseClient, load_env

SHARED_PHONE_TAG = "Téléphone partagé"

results: list[tuple[bool, str]] = []


def check(cond: bool, label: str, detail: Any = None) -> bool:
    results.append((bool(cond), label))
    mark = "OK  " if cond else "ÉCHEC"
    print(f"  [{mark}] {label}")
    if not cond and detail is not None:
        print(f"          → {detail}")
    return bool(cond)


def post(base_url: str, api_key: str | None, payload: Any) -> tuple[int, dict]:
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/api/leads/import",
        method="POST",
        data=json.dumps(payload).encode("utf-8"),
    )
    req.add_header("Content-Type", "application/json")
    if api_key:
        req.add_header("x-api-key", api_key)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(body)
        except json.JSONDecodeError:
            return e.code, {"raw": body}


def one(db: SupabaseClient, **filters) -> dict | None:
    rows = db.select("companies", **filters)
    return rows[0] if rows else None


def main() -> int:
    parser = argparse.ArgumentParser(description="Test d'intégration de /api/leads/import")
    parser.add_argument("--base-url", default="http://localhost:3000")
    parser.add_argument("--keep", action="store_true", help="Ne pas supprimer les données de test")
    args = parser.parse_args()

    load_env(ROOT / ".env")
    load_env(ROOT / ".env.local")
    api_key = os.environ.get("LEADGEN_API_KEY")
    if not api_key:
        print("LEADGEN_API_KEY introuvable (.env / .env.local).", file=sys.stderr)
        return 1
    db = SupabaseClient()

    run = secrets.token_hex(3)
    pid = lambda s: f"test_lge_{run}_{s}"  # noqa: E731
    tag = f"TEST_LGE {run}"
    campaign = f"{tag} campagne"
    n = int(run, 16) % 90 + 10  # 2 chiffres propres à ce run
    phone_a = f"01 99 00 {n} 01"
    phone_b = f"01 99 00 {n} 02"
    phone_d = f"01 99 00 {n} 03"

    profiles = db.select("profiles", select="id", limit="2")
    owner_1 = profiles[0]["id"] if profiles else None
    owner_2 = profiles[1]["id"] if len(profiles) > 1 else None

    print(f"Run {run} — serveur {args.base_url}")
    try:
        # ---- 8. Sans clé → 401 -------------------------------------------
        print("\n8. Authentification")
        status, _ = post(args.base_url, None, [])
        check(status == 401, "requête sans clé → 401", status)

        # ---- 1. Création complète ------------------------------------------
        print("\n1. Création (score moteur, barres, tags, campagne, owner, Passe 2)")
        pass2 = {
            "siren": "552081317",
            "siret": "55208131700011",
            "reviews_last_90_days": 7,
            "last_review_date": "2026-11-02",
            "negative_reviews_count_6m": 3,
            "owner_response_rate": 42,
            "last_negative_review_text": "Attente de 45 minutes, personne ne s'excuse.",
            "last_negative_review_date": "2026-10-15",
            "recommended_angle": "Aucune réponse aux avis négatifs",
            "call_script_hook": "J'ai lu votre dernier avis du 15 octobre…",
            "ai_icebreaker": "Vos 3 avis négatifs récents restent sans réponse.",
        }
        payload = {
            "campaign_name": campaign,
            "owner_id": owner_1,
            "metadata": {"trigger": "manual", "query": "coiffeur", "location": "Testville"},
            "leads": [{
                "company": {
                    "place_id": pid("A"), "name": f"{tag} Salon A", "city": "Testville",
                    "postal_code": "69002", "phone": phone_a,
                    "tags": ["Sponsorisé", "Planity"],
                    "lead_score": 72, "lead_tier": "B",
                    "score_breakdown": [
                        {"label": "Avis négatifs", "score": 18, "max": 25},
                        {"label": "Sponsorisé", "score": 10, "max": 10},
                    ],
                    **pass2,
                },
                "contact": {"first_name": "Julie", "title": "Gérante",
                            "linkedin_url": "https://linkedin.example/julie",
                            "is_decision_maker": True},
            }],
        }
        status, res = post(args.base_url, api_key, payload)
        check(status == 200 and res.get("inserted") == 1, "réponse 200, 1 fiche créée", res)
        check(res.get("campaign_reused") is False, "campagne créée", res)
        a = one(db, google_place_id=f"eq.{pid('A')}")
        check(a is not None, "fiche A en base")
        if a:
            check(a["score_source"] == "engine" and a["lead_score"] == 72 and a["lead_tier"] == "B",
                  "score moteur conservé (72 / B / engine)", a.get("score_source"))
            check(a["score_breakdown"] == payload["leads"][0]["company"]["score_breakdown"],
                  "barres génériques stockées telles quelles", a.get("score_breakdown"))
            check(a["tags"] == ["Sponsorisé", "Planity"], "tags stockés", a.get("tags"))
            check(a["phone_normalized"] == f"+3319900{n}01",
                  "phone_normalized calculé par le trigger", a.get("phone_normalized"))
            for k, v in pass2.items():
                check(a[k] == v, f"Passe 2 : {k} relu à l'identique", f"{a[k]!r} ≠ {v!r}")
            if owner_1:
                check(a["owner_id"] == owner_1, "owner_id posé à la création", a.get("owner_id"))
            batches = db.select("scrape_batches", name=f"eq.{campaign}")
            check(len(batches) == 1, "une seule campagne de ce nom", len(batches))
            if batches:
                b = batches[0]
                check(a["batch_id"] == b["id"], "fiche rattachée à la campagne")
                check((b.get("metadata") or {}).get("trigger") == "manual", "metadata stockée",
                      b.get("metadata"))
                if owner_1:
                    check(b["imported_by"] == owner_1, "imported_by = owner_id", b.get("imported_by"))

        # ---- 2 & 3. Renvoi partiel : rien n'est effacé, campagne réutilisée --
        print("\n2-3. Renvoi partiel (null / vide), même campagne")
        status, res = post(args.base_url, api_key, {
            "campaign_name": campaign,
            "owner_id": owner_2 or owner_1,
            "metadata": {"query": "coiffeur 2"},
            "leads": [{
                "company": {
                    "place_id": pid("A"), "name": f"{tag} Salon A",
                    "siren": None, "recommended_angle": "", "tags": ["planity", "Réseau"],
                    "last_review_date": "il y a 2 semaines",
                },
                "contact": {"first_name": "Julie", "email": "julie@example.com"},
            }],
        })
        check(status == 200 and res.get("updated") == 1, "réponse 200, 1 fiche mise à jour", res)
        check(res.get("campaign_reused") is True, "campagne réutilisée", res)
        check(any("last_review_date ignoré" in w for w in res.get("warnings", [])),
              "date invalide signalée en avertissement (pas de 500)", res.get("warnings"))
        a2 = one(db, google_place_id=f"eq.{pid('A')}")
        if a2:
            check(a2["siren"] == pass2["siren"], "siren non effacé par null")
            check(a2["recommended_angle"] == pass2["recommended_angle"], "angle non effacé par \"\"")
            check(a2["last_review_date"] == pass2["last_review_date"], "date conservée")
            check(a2["tags"] == ["Sponsorisé", "Planity", "Réseau"], "tags unis sans doublon",
                  a2.get("tags"))
            check(a2["lead_score"] == 72 and a2["score_source"] == "engine",
                  "score moteur conservé sans score dans le renvoi", a2.get("lead_score"))
            if owner_1:
                check(a2["owner_id"] == owner_1, "owner_id jamais écrasé", a2.get("owner_id"))
            contacts = db.select("contacts", company_id=f"eq.{a2['id']}")
            check(len(contacts) == 1, "pas de contact en double", len(contacts))
            if contacts:
                c = contacts[0]
                check(c["title"] == "Gérante" and c["is_decision_maker"] is True
                      and c["linkedin_url"] == "https://linkedin.example/julie",
                      "contact : champs absents non effacés", c)
        batches = db.select("scrape_batches", name=f"eq.{campaign}")
        if batches:
            b = batches[0]
            check(b["rows_count"] == 1, "rows_count exact (1)", b.get("rows_count"))
            meta = b.get("metadata") or {}
            check(meta.get("trigger") == "manual" and meta.get("query") == "coiffeur 2",
                  "metadata fusionnée", meta)

        # ---- 4. Fusion par téléphone sur une fiche sans place_id -------------
        print("\n4. Fusion par téléphone (fiche sans place_id)")
        pre = db.insert("companies", {
            "name": f"{tag} Bouchon", "postal_code": "69002", "phone": phone_b,
            "notes": "Rappeler lundi",
        })[0]
        status, res = post(args.base_url, api_key, {
            "campaign_name": campaign,
            "leads": [{"company": {
                "place_id": pid("B"), "name": f"{tag} Bouchon", "postal_code": "69002",
                "phone": "+33 (0)1 99 00 " + f"{n} 02", "city": "Testville",
            }}],
        })
        check(status == 200 and res.get("merged_by_phone") == 1 and res.get("inserted") == 0,
              "rattachée par téléphone, aucune création", res)
        merged = one(db, id=f"eq.{pre['id']}")
        if merged:
            check(merged["google_place_id"] == pid("B"), "place_id associé à la fiche existante")
            check(merged["notes"] == "Rappeler lundi", "notes commerciales préservées")
            check(merged["city"] == "Testville", "données du moteur fusionnées")

        # ---- 5. Téléphone partagé --------------------------------------------
        print("\n5. Téléphone partagé (autre établissement, même numéro)")
        status, res = post(args.base_url, api_key, {
            "campaign_name": campaign,
            "leads": [{"company": {
                "place_id": pid("C"), "name": f"{tag} Autre enseigne", "postal_code": "75011",
                "phone": phone_a,
            }}],
        })
        check(status == 200 and res.get("inserted") == 1, "nouvelle fiche créée (pas de fusion)", res)
        a3 = one(db, google_place_id=f"eq.{pid('A')}")
        c3 = one(db, google_place_id=f"eq.{pid('C')}")
        check(bool(a3) and SHARED_PHONE_TAG in a3["tags"], "tag posé sur la fiche existante",
              a3 and a3.get("tags"))
        check(bool(c3) and SHARED_PHONE_TAG in c3["tags"], "tag posé sur la nouvelle fiche",
              c3 and c3.get("tags"))

        # ---- 7. Un lead invalide n'empêche pas les autres ----------------------
        print("\n7. Lead invalide au milieu d'un lot")
        status, res = post(args.base_url, api_key, {
            "campaign_name": campaign,
            "leads": [
                {"company": {"place_id": pid("D"), "name": f"{tag} D", "phone": phone_d,
                             "owner_response_rate": "85,7 %", "is_claimed": "false"}},
                {"company": {"name": "sans place_id"}},
            ],
        })
        check(status == 200 and res.get("inserted") == 1 and res.get("skipped") == 1,
              "1 importé, 1 rejeté, réponse 200", res)
        d = one(db, google_place_id=f"eq.{pid('D')}")
        if d:
            check(d["owner_response_rate"] == 86, "taux décimal « 85,7 % » arrondi à 86",
                  d.get("owner_response_rate"))
            check(d["is_claimed"] is False, "« false » enregistré comme false", d.get("is_claimed"))

    finally:
        if args.keep:
            print(f"\n--keep : données conservées (préfixes test_lge_{run}_ / « {tag} »).")
        else:
            removed = db.delete("companies", google_place_id=f"like.test_lge_{run}_*")
            removed += db.delete("companies", name=f"like.{tag}*")
            batches = db.delete("scrape_batches", name=f"like.{tag}*")
            print(f"\nNettoyage : {len(removed)} fiche(s), {len(batches)} campagne(s) supprimée(s).")

    failed = [label for ok, label in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} vérifications réussies.")
    if failed:
        print("Échecs :")
        for label in failed:
            print(f"  - {label}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
