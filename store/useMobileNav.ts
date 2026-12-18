"use client";

// État du tiroir de navigation mobile (< lg). Partagé entre la Topbar
// (bouton hamburger) et la Sidebar (tiroir), qui sont sœurs dans le layout.
// Fermé par défaut : rendu serveur et premier rendu client identiques.

import { create } from "zustand";

interface MobileNavStore {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const useMobileNav = create<MobileNavStore>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
