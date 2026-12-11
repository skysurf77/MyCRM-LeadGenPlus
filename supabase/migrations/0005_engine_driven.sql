-- =====================================================================
-- 0005_engine_driven.sql — MyCRM 100 % pilotable par LeadGenEngine
-- À exécuter APRÈS 0004_leadgen_schema.sql. Idempotent (re-jouable).
--
-- Ajoute : tags génériques, provenance du score, téléphone normalisé
-- (calculé par trigger), métadonnées de campagne. Aucune colonne
-- existante n'est modifiée ni supprimée : l'ancien code reste compatible.
--
-- NOTE : aucun enum n'est touché, le script s'exécute en une seule fois.
-- À exécuter AVANT de déployer le code qui lit ces colonnes.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tags génériques (badges + filtre de la liste Entreprises)
-- ---------------------------------------------------------------------
-- Ici le rétro-remplissage par `default '{}'` est VOULU : un tableau vide
-- n'est pas une fausse étiquette (contrairement à `source`, cf. 0004).
alter table public.companies
  add column if not exists tags text[] not null default '{}';

create index if not exists idx_companies_tags on public.companies using gin (tags);

do $$ begin
  alter table public.companies
    add constraint companies_tags_max check (cardinality(tags) <= 50);
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- 2. Provenance du score : 'crm' (barème maison) ou 'engine' (LeadGenEngine)
-- ---------------------------------------------------------------------
-- Ajoutée SANS défaut, remplie par heuristique, PUIS défaut posé : un
-- `add column ... default 'crm'` étiquetterait d'office en 'crm' les fiches
-- déjà scorées par le moteur.
alter table public.companies
  add column if not exists score_source text;

-- Heuristique de reprise : une fiche est « moteur » si le moteur a fourni
-- une explication textuelle, ou si elle vient de LeadGenEngine sans détail
-- chiffré (la route de 0004 n'écrivait `score_breakdown` que pour un score
-- recalculé par le CRM).
update public.companies
set score_source = case
  when score_breakdown_text is not null then 'engine'
  when source is not null and score_breakdown is null then 'engine'
  else 'crm'
end
where score_source is null;

alter table public.companies
  alter column score_source set default 'crm';

alter table public.companies
  alter column score_source set not null;

do $$ begin
  alter table public.companies
    add constraint companies_score_source_values
    check (score_source in ('crm', 'engine'));
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- 3. Téléphone normalisé (E.164) — calculé côté serveur par trigger
-- ---------------------------------------------------------------------
-- /!\ Copie conforme de `normalizePhone()` dans lib/phone.ts. Les deux
--     sont vérifiées sur les mêmes cas (lib/__fixtures__/phones.json).
--     Toute modification doit être faite DES DEUX CÔTÉS.
--
-- Règles (pays par défaut : France, +33) :
--   - « (0) » retiré (« +33 (0)1 23… ») ;
--   - « +… » : déjà international ; « 00… » : préfixe international ;
--   - 10 chiffres commençant par 0 : national français ;
--   - 9 chiffres commençant par 1-9 : zéro initial perdu (export Excel) ;
--   - « +330… » : zéro de trunk retiré ;
--   - résultat hors 8-15 chiffres : null (inexploitable, ex. avec poste).
-- Limite connue : les DOM (0590, 0262…) donnent +33…, cohérent pour la
-- déduplication mais pas un E.164 composable.
create or replace function public.normalize_phone_e164(p text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  cleaned text;
  digits text;
  intl boolean;
begin
  if p is null then
    return null;
  end if;

  cleaned := replace(p, '(0)', '');
  intl := left(btrim(cleaned), 1) = '+';
  digits := regexp_replace(cleaned, '[^0-9]', '', 'g');

  if digits = '' then
    return null;
  end if;

  if intl then
    null; -- déjà international
  elsif left(digits, 2) = '00' then
    digits := substr(digits, 3);
  elsif length(digits) = 10 and left(digits, 1) = '0' then
    digits := '33' || substr(digits, 2);
  elsif length(digits) = 9 and left(digits, 1) <> '0' then
    digits := '33' || digits;
  else
    return null;
  end if;

  if left(digits, 3) = '330' and length(digits) = 12 then
    digits := '33' || substr(digits, 4);
  end if;

  if length(digits) < 8 or length(digits) > 15 then
    return null;
  end if;

  return '+' || digits;
end;
$$;

alter table public.companies
  add column if not exists phone_normalized text;

-- Toujours recalculée à partir de `phone` : aucune voie d'écriture (route,
-- navigateur, outil Python, SQL Editor) ne peut la désynchroniser.
create or replace function public.companies_set_phone_normalized()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.phone_normalized := public.normalize_phone_e164(new.phone);
  return new;
end;
$$;

drop trigger if exists trg_companies_phone_normalized on public.companies;
create trigger trg_companies_phone_normalized
  before insert or update on public.companies
  for each row execute function public.companies_set_phone_normalized();

-- Reprise de l'existant.
update public.companies
set phone_normalized = public.normalize_phone_e164(phone)
where phone_normalized is distinct from public.normalize_phone_e164(phone);

-- Index NON unique : deux établissements distincts d'un même réseau
-- peuvent partager un standard. Ils reçoivent le tag « Téléphone partagé ».
create index if not exists idx_companies_phone_normalized
  on public.companies (phone_normalized)
  where phone_normalized is not null;

-- ---------------------------------------------------------------------
-- 4. Garde-fou : unicité de google_place_id (posée par 0001_init.sql)
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
    from pg_index i
    join pg_attribute a
      on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
    where i.indrelid = 'public.companies'::regclass
      and i.indisunique
      and i.indnatts = 1
      and i.indpred is null
      and a.attname = 'google_place_id'
  ) then
    alter table public.companies
      add constraint companies_google_place_id_key unique (google_place_id);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 5. Campagnes : métadonnées d'origine du lot + recherche par nom
-- ---------------------------------------------------------------------
-- Ex. {"trigger": "manual" | "client_form" | "scheduled", "query": "...",
--      "location": "..."}. Forme libre : le moteur décide.
alter table public.scrape_batches
  add column if not exists metadata jsonb;

-- Non unique : des noms en double peuvent déjà exister. La route réutilise
-- la campagne la plus récente portant le nom demandé.
create index if not exists idx_scrape_batches_name on public.scrape_batches (name);

-- ---------------------------------------------------------------------
-- Commentaires de colonnes
-- ---------------------------------------------------------------------
comment on column public.companies.tags is
  'Tags génériques fournis par LeadGenEngine (ex. Sponsorisé, Planity). Fusion par union, jamais effacés par un import.';
comment on column public.companies.score_source is
  'Provenance du score : crm (barème tools/scoring_config.json) ou engine (LeadGenEngine, jamais recalculé par le CRM).';
comment on column public.companies.phone_normalized is
  'Téléphone au format E.164, calculé par trigger depuis `phone`. Index non unique (standard partagé possible).';
comment on column public.scrape_batches.metadata is
  'Origine du lot : {"trigger": "manual" | "client_form" | "scheduled", "query": …, "location": …}.';

-- ---------------------------------------------------------------------
-- Rappel : la policy `team_all` de 0001_init.sql couvre déjà ces tables.
-- Aucune nouvelle policy nécessaire.
-- ---------------------------------------------------------------------
