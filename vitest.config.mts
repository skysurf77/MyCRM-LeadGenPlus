import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Tests unitaires des fonctions pures (lib/). Aucun accès réseau ni base :
// l'intégration réelle est couverte par tools/test_leads_import.py.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    include: ["lib/**/*.test.ts"],
    environment: "node",
  },
});
