"use client";

import { Tag } from "lucide-react";

/** Tags génériques de la fiche (décidés par LeadGenEngine), en petits badges
 *  discrets. Rien n'est affiché si la fiche n'en a aucun. */
export function CompanyTags({ tags }: { tags: readonly string[] | null | undefined }) {
  if (!tags || tags.length === 0) return null;
  return (
    <ul className="mt-1.5 flex flex-wrap gap-1" aria-label="Tags">
      {tags.map((t) => (
        <li
          key={t}
          className="inline-flex items-center gap-1 rounded-full border border-border px-1.5 py-px text-[11px] leading-4 text-muted-foreground"
        >
          <Tag className="h-2.5 w-2.5" aria-hidden />
          {t}
        </li>
      ))}
    </ul>
  );
}
