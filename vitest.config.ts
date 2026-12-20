import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Las pruebas corren dentro de workerd, el mismo runtime de producción.
// Así detectamos librerías que no funcionan en Workers antes de desplegar.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      // Cuota pequeña para poder agotarla en las pruebas. Las pruebas usan el facilitador público
      // de testnet, que no pide llaves, aunque wrangler.toml apunte al de Coinbase.
      miniflare: { bindings: { FREE_CALLS_PER_DAY: "3", FACILITATOR_URL: "https://x402.org/facilitator" } },
    }),
  ],
});
