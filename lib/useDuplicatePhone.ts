"use client";

// Avertissement léger « ce numéro existe déjà » pour un champ téléphone.
// Utilisé par le panneau entreprise (édition) ; réutilisable tel quel par un
// futur formulaire de création (passer `excludeId = null`).
// N'empêche jamais l'enregistrement : deux établissements d'un même réseau
// peuvent légitimement partager un standard.

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { normalizePhone } from "@/lib/phone";

export interface PhoneDuplicate {
  id: string;
  name: string;
  city: string | null;
}

const DEBOUNCE_MS = 400;

export function useDuplicatePhone(
  phone: string,
  excludeId: string | null,
  enabled = true
): PhoneDuplicate[] {
  const [duplicates, setDuplicates] = useState<PhoneDuplicate[]>([]);

  useEffect(() => {
    const normalized = enabled ? normalizePhone(phone) : null;
    if (!normalized) {
      setDuplicates([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      let query = createClient()
        .from("companies")
        .select("id, name, city")
        .eq("phone_normalized", normalized)
        .limit(3);
      if (excludeId) query = query.neq("id", excludeId);
      const { data, error } = await query;
      // En cas d'erreur (ex. migration 0005 pas encore passée), on se tait :
      // c'est un confort, pas un contrôle bloquant.
      if (!cancelled) setDuplicates(error ? [] : ((data ?? []) as PhoneDuplicate[]));
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phone, excludeId, enabled]);

  return duplicates;
}
