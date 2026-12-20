import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Las pruebas corren dentro de workerd, el mismo runtime de producción.
// Así detectamos librerías que no funcionan en Workers antes de desplegar.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      // Cuota pequeña para poder agotarla en las pruebas. Las pruebas corren en testnet con el
      // facilitador público, que no pide llaves, aunque wrangler.toml apunte a mainnet y a Coinbase.
      miniflare: {
        bindings: { FREE_CALLS_PER_DAY: "3", X402_NETWORK: "eip155:84532", FACILITATOR_URL: "https://x402.org/facilitator" },
      },
    }),
  ],
});
