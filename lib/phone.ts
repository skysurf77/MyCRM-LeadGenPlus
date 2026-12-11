// Normalisation des téléphones au format E.164 (pays par défaut : France).
//
// /!\ Copie conforme de `public.normalize_phone_e164()` dans
//     supabase/migrations/0005_engine_driven.sql. En base, c'est un trigger
//     qui calcule `companies.phone_normalized` ; cette version TypeScript ne
//     sert qu'à RECHERCHER (dédoublonnage à l'import, avertissement dans la
//     fiche). Les deux sont vérifiées sur les mêmes cas :
//     lib/__fixtures__/phones.json. Toute modification se fait DES DEUX CÔTÉS.

/** Indicatif appliqué aux numéros nationaux (sans « + » ni « 00 »). */
export const DEFAULT_COUNTRY_CODE = "33";

export function normalizePhone(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;

  const cleaned = raw.split("(0)").join("");
  // btrim() SQL ne retire que les espaces : on fait de même.
  const intl = cleaned.replace(/^ +/, "").startsWith("+");
  let digits = cleaned.replace(/[^0-9]/g, "");

  if (digits === "") return null;

  if (intl) {
    // déjà international
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.length === 10 && digits.startsWith("0")) {
    digits = DEFAULT_COUNTRY_CODE + digits.slice(1);
  } else if (digits.length === 9 && !digits.startsWith("0")) {
    digits = DEFAULT_COUNTRY_CODE + digits;
  } else {
    return null;
  }

  if (digits.startsWith(`${DEFAULT_COUNTRY_CODE}0`) && digits.length === 12) {
    digits = DEFAULT_COUNTRY_CODE + digits.slice(3);
  }

  if (digits.length < 8 || digits.length > 15) return null;

  return `+${digits}`;
}
