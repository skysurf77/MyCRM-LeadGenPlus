# Workflow — Import de leads scrapés

## Objectif
Importer des fiches d'établissements (Google Business Profiles / Google Maps) depuis
un fichier CSV ou JSON, les normaliser, les scorer et les enregistrer dans le CRM
en évitant les doublons.

## Trois voies d'import
1. **Depuis l'app** (recommandé pour l'utilisateur) : bouton « Importer des leads »
   → modale. Appelle `POST /api/import`. Déduplique, score, crée une campagne.
2. **En ligne de commande** (couche WAT, pour automatisation/batch) :
   `python tools/import_leads.py <fichier> [--batch-name "..."] [--dry-run]`.
3. **API machine-to-machine** pour le moteur externe `LeadGenEngine` :
   `POST /api/leads/import` (voir section dédiée plus bas).

Les voies 1 et 2 partagent exactement la même logique de mapping et de scoring.

## Schéma d'entrée standard (champs canoniques)
`name, category, address, city, postal_code, phone, website, google_maps_url,
place_id, rating, reviews_count, latitude, longitude`

- Seul **`name`** est obligatoire.
- **`place_id`** sert à la déduplication (upsert). Sans lui, pas de dédup possible.
- Modèles téléchargeables : `public/templates/leads_template.{csv,json}`
  (aussi exposés dans la modale d'import).

## Mapping tolérant
Les alias de colonnes courants (Apify, Serper, exports divers) sont absorbés
automatiquement — voir `ALIASES` dans `app/api/import/route.ts` et
`tools/import_leads.py` (gardés synchronisés). Exemples : `title`→name,
`totalScore`→rating, `reviewsCount`→reviews_count, `placeId`→place_id.

## Déduplication
- Intra-fichier : deux lignes avec le même `place_id` → la 2e est ignorée (signalée).
- Base : upsert `on_conflict = google_place_id`. Un ré-import **met à jour** la fiche
  (données rafraîchies + score recalculé) **sans écraser** le travail commercial
  (statut, notes, propriétaire ne sont pas dans le payload d'import).
- Une fiche dont le score vient de LeadGenEngine (`score_source = 'engine'`)
  **garde ce score** : le barème maison ne l'écrase jamais lors d'un ré-import.

## Procédure (CLI)
```bash
# 1. Vérifier d'abord sans rien écrire
python tools/import_leads.py .tmp/leads.csv --dry-run

# 2. Importer pour de vrai (nécessite .env avec clés Supabase)
python tools/import_leads.py .tmp/leads.csv --batch-name "Restaurants Lyon — Nov 2026"
```

## Sécurité (checklist secure.md)
- Route API : authentification requise + rate limiting (configurable via `.env`).
- Écritures faites avec la clé **service role** (serveur uniquement), jamais exposée.
- Validation du corps avec Zod ; taille max 20 000 lignes.

## Voie 3 — API d'ingestion LeadGenEngine

`POST /api/leads/import` — ingestion du modèle complet de prospection Google
Business Profile (audit des avis, benchmark local, angle de vente, accroche IA).
Schéma : `supabase/migrations/0004_leadgen_schema.sql` puis
`0005_engine_driven.sql` (tags, provenance du score, téléphone normalisé,
métadonnées de campagne).

Le CRM est un **réceptacle générique** : c'est LeadGenEngine qui décide du
barème, des libellés de critères, des tags et des campagnes. Aucune règle propre
à un client n'est codée dans le CRM.

**Code** : la route (`app/api/leads/import/route.ts`) n'est qu'une orchestration.
La validation est dans `lib/leads/schema.ts`, le rapprochement et la fusion dans
`lib/leads/plan.ts` (logique pure, testée par `npm test`).

**Authentification** : header `x-api-key`, comparé à `LEADGEN_API_KEY` en temps
constant. Pas de session utilisateur (le proxy exclut déjà `/api`).
Si `LEADGEN_API_KEY` n'est pas défini côté serveur, la route répond **503** —
jamais « on laisse passer ».

**Entrée** : un tableau JSON racine (ancien format, toujours accepté), ou :

```jsonc
{
  "campaign_name": "Coiffeurs Lyon — déc. 2026",   // optionnel
  "owner_id": "uuid d'un profil du CRM",            // optionnel, création seulement
  "metadata": { "trigger": "manual", "query": "coiffeur", "location": "Lyon" }, // optionnel
  "leads": [{
    "company": {
      "place_id": "…", "name": "…",                 // seuls champs obligatoires
      "tags": ["Sponsorisé", "Planity"],
      "lead_score": 72, "lead_tier": "B",
      "score_breakdown": [{ "label": "Avis négatifs", "score": 18, "max": 25 }],
      "…": "champs 0004 : siren, reviews_last_90_days, ai_icebreaker, etc."
    },
    "contact": { "first_name": "…", "email": "…" }  // optionnel
  }]
}
```

Plafond : **500 leads par requête**, rate limit réglé par
`LEADGEN_RATE_LIMIT_MAX` / `LEADGEN_RATE_LIMIT_WINDOW_SECONDS`.
`metadata.trigger` vaut `manual`, `client_form` ou `scheduled` ; les autres clés
sont libres (10 Ko max).

**Sortie** : `{ inserted, updated, merged_by_phone, shared_phone, skipped,
errors, warnings, contacts_inserted, contacts_updated, batchName, campaign_id,
campaign_reused }`. `skipped` = nombre de leads **rejetés** (sans `place_id` ou
`name` exploitable) ; `warnings` = champs ignorés ou tronqués, fusions,
remplacements de `place_id` (200 au plus).

### Validation : tolérante champ par champ
- Seuls `place_id` et `name` peuvent faire rejeter un lead. **Un lead rejeté
  n'empêche jamais les autres** d'être importés (réponse 200 avec `errors`).
- Un champ d'enrichissement **invalide est ignoré** (il devient `null`, donc la
  valeur en base est conservée) et signalé dans `warnings`. Exemples :
  date relative (« il y a 2 semaines »), SIREN de mauvaise longueur, taux > 100.
- `""` vaut **absent**. Nombres en chaîne acceptés (`"4,3"`, `"85,7 %"`),
  entiers arrondis. Booléens : `true/false`, `"true"/"false"`, `1/0`, `"oui"/"non"`.
- Dates : `YYYY-MM-DD` ou date-heure ISO (la date écrite est conservée telle quelle).
- SIREN / SIRET : nombre ou chaîne formatée (« 552 081 317 »), 9 / 14 chiffres.
- `opening_hours` : objet `{ jour: horaires }` ou tableau Apify `[{ day, hours }]`.
- `local_competitor_benchmark` : les clés inconnues sont **conservées**.
- Textes trop longs (5 000 caractères pour les textes d'outreach) : **tronqués**.

### Règles de fusion (à connaître avant de brancher le moteur)
- **Fusion non destructive** : un champ absent ou `null` dans le payload *conserve*
  la valeur déjà en base. Un ré-scraping partiel n'efface donc jamais un SIREN ou
  un benchmark déjà connu. `lifecycle_status`, `notes` et `owner_id` ne sont
  jamais touchés sur une fiche existante — le travail commercial est intouchable.
- **Tags** : union sans doublon (insensible à la casse, la casse déjà en base
  gagne). Jamais retirés par un import ; `null` ou absent = inchangés.
- **Scoring** (`companies.score_source`) :
  - `lead_score` **et** `lead_tier` fournis → score du moteur, `score_source =
    'engine'`. Les barres `score_breakdown` du moteur sont stockées telles quelles ;
    sans barres, les précédentes ne sont gardées que si elles venaient du moteur
    pour le **même** score.
  - Rien de fourni sur une fiche déjà `engine` (ex. enrichissement Passe 2) → le
    score du moteur est **conservé**, jamais remplacé par le barème maison.
  - Rien de fourni sur une fiche `crm` ou nouvelle → le CRM recalcule avec
    `tools/scoring_config.json`.
  - `score_breakdown` sans score/tier → ignoré (avertissement) : jamais de barres
    incohérentes avec le score affiché.
  - Le bouton « Enregistrer » de la fiche, l'import par la modale et
    `tools/import_leads.py` **ne recalculent jamais** une fiche `engine`.
- **Campagne** : `campaign_name`, sinon `LeadGenEngine — JJ/MM/AAAA` (heure de
  Paris). Une campagne existante de même nom est **réutilisée** (la plus récente)
  et ses `metadata` sont fusionnées (clés entrantes prioritaires). `rows_count` est
  recompté après chaque appel. `owner_id` → `scrape_batches.imported_by`, à la
  création seulement. Pas d'index unique sur le nom : deux appels **simultanés**
  avec un nom nouveau pourraient créer deux campagnes (sans gravité avec un
  moteur unique).
- `batch_id` n'est posé que sur les fiches qui n'en ont pas : l'attribution de
  campagne d'origine est préservée lors des relances de scraping.
- `owner_id` : doit correspondre à un profil existant, sinon il est ignoré
  (avertissement) — la clé étrangère ferait sinon échouer tout le lot.

### Anti-doublons
1. **Dans le lot** : deux leads de même `place_id` sont **fusionnés** (le plus
   récent l'emporte champ par champ quand il apporte une valeur).
2. **Par `google_place_id`** (index unique depuis 0001) : mise à jour.
3. **Sinon par `phone_normalized`** (E.164, calculé par trigger, index NON unique) :
   - fiche du **même établissement** (même code postal + nom proche) → fusion,
     le `place_id` lui est associé (remplacé s'il était différent, avec avertissement) ;
   - sinon fiche **sans `place_id`** → fusion, sauf si les deux codes postaux sont
     connus et **différents** (standard partagé d'un réseau) ;
   - une fiche déjà rattachée par un autre lead du lot n'est jamais réclamée deux
     fois (Postgres refuserait l'upsert entier).
4. Sinon : nouvelle fiche.
5. Dès que deux fiches **distinctes** ont le même numéro normalisé, toutes reçoivent
   le tag **« Téléphone partagé »** (fiches du lot et fiches existantes).

Écriture : `upsert(..., { onConflict: "id" })` pour les fiches existantes (sans
`owner_id`, `lifecycle_status`, `notes`), puis `insert` des nouvelles.

**Téléphone normalisé** : `public.normalize_phone_e164()` (SQL, trigger) et
`normalizePhone()` (`lib/phone.ts`, recherche) sont des **copies conformes**,
vérifiées sur les mêmes cas (`lib/__fixtures__/phones.json`). Toute
modification se fait des deux côtés. Pays par défaut : France. Les numéros des
DOM sont normalisés en `+33…` (cohérent pour le dédoublonnage, pas un E.164
composable).

- **Contacts** : dédup sur `(company_id, email)` puis repli sur le nom, e-mails
  normalisés en minuscules. La route fait un **select puis update/insert**, et non
  un upsert (voir la leçon 42P10 ci-dessous). Fusion non destructive : un champ
  absent ne remet plus à `null` le titre, le LinkedIn ou le statut de décideur.

### Tests
- `npm test` : validation, fusion, anti-doublons, téléphones, tags, barres de score.
- `python tools/test_leads_import.py [--base-url …]` : bout en bout contre un
  serveur lancé (données préfixées `test_lge_` / `TEST_LGE`, supprimées à la fin).
  Prérequis : 0005 exécutée, `LEADGEN_API_KEY` du serveur dans `.env.local`.

## Leçons apprises
- Toujours lancer `--dry-run` sur un nouveau format de scraper pour vérifier le
  mapping avant d'écrire en base.
- Les `reviews_count` arrivent parfois en flottant ou avec séparateur — ils sont
  convertis et arrondis à l'entier.
- **Postgres ≥ 11 : `add column ... default` rétro-remplit les lignes existantes.**
  Ajouter `source text default 'LeadGenEngine_Apify_GMaps'` en une seule
  instruction aurait étiqueté les 30 commerces de seed et tous les imports CSV
  comme venant de LeadGenEngine. Il faut ajouter la colonne **sans** défaut, puis
  `alter column ... set default` dans une seconde instruction : l'existant reste
  `null`, seules les nouvelles lignes portent le défaut.
- **`add column if not exists` est silencieux sur un conflit de type.** La colonne
  `score_breakdown` existait déjà en `jsonb` ; demander un `score_breakdown text`
  n'aurait produit aucune erreur et aucune colonne. Toujours vérifier
  `information_schema.columns` avant d'ajouter une colonne qu'on croit absente.
- **PostgREST refuse un upsert dont les objets n'ont pas les mêmes clés**
  (`All object keys must match`). Les lignes sont donc normalisées sur une liste
  de colonnes fixe (`COMPANY_COLUMNS`) avant l'appel.
- **Un index unique PARTIEL ne peut pas servir de cible à un upsert PostgREST.**
  Vécu sur `uniq_contacts_company_email` (`where email is not null`) :
  `upsert(..., { onConflict: "company_id,email" })` échouait systématiquement en
  `42P10 there is no unique or exclusion constraint matching the ON CONFLICT
  specification`. Postgres n'infère un index partiel que si le prédicat de
  l'index est répété dans la requête (`ON CONFLICT (...) WHERE email is not
  null`), ce que PostgREST ne sait pas émettre. Deux solutions : un index
  **total**, ou — retenu ici — un **select puis update/insert explicite**, qui
  garde l'index partiel comme simple garde-fou d'intégrité.
  Sonde de diagnostic rapide, sans rien écrire (un `company_id` inexistant
  renvoie `42P10` si l'index est en cause, `23503` s'il fonctionne) :
  ```bash
  curl -s -X POST "$SUPABASE_URL/rest/v1/contacts?on_conflict=company_id,email" \
    -H "apikey: $KEY" -H "Authorization: Bearer $KEY" \
    -H "Content-Type: application/json" -H "Prefer: resolution=merge-duplicates" \
    --data '{"company_id":"00000000-0000-4000-8000-000000000000","email":"x@y.invalid"}'
  ```
- **`z.coerce.number()` transforme `""` en `0`** (car `Number("") === 0`) et
  **`z.coerce.boolean()` transforme `"false"` en `true`** (`Boolean("false")`).
  Sur un import, c'est une fausse donnée silencieuse. Les champs sont désormais
  convertis par des fonctions explicites (`lib/leads/schema.ts`).
- **Une chaîne libre écrite dans une colonne `date` fait échouer l'upsert du lot
  entier** (« il y a 2 semaines » → erreur 22007 → 500, 500 leads perdus). Toujours
  valider le format côté route et ignorer le champ invalide plutôt que le lot.
- **`keep()` ne protège que de `null`/`undefined`** : un `""` passait la validation
  et écrasait la valeur en base. `""` est maintenant ramené à `null` avant la fusion.
- **`.in()` sur 500 identifiants** met ~15 Ko dans l'URL de la requête PostgREST :
  lecture découpée en paquets de 100.
- **Toujours renvoyer le message d'erreur Postgres dans `errors`.** La première
  version rapportait un « Contact non enregistré » générique : impossible de
  diagnostiquer. Cette route est machine-to-machine et authentifiée par clé, le
  détail technique y est utile (il reste hors de l'UI).
