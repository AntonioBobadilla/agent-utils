import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// Las pruebas corren dentro de workerd, el mismo runtime de producción.
// Así detectamos librerías que no funcionan en Workers antes de desplegar.
export default defineConfig(async () => {
  // Migraciones de D1 (métricas): las pruebas las aplican con applyD1Migrations.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.toml" },
        // Cuota pequeña para poder agotarla en las pruebas. Las pruebas corren en testnet con el
        // facilitador público, que no pide llaves, aunque wrangler.toml apunte a mainnet y a Coinbase.
        miniflare: {
          bindings: {
            FREE_CALLS_PER_DAY: "3",
            X402_NETWORK: "eip155:84532",
            FACILITATOR_URL: "https://x402.org/facilitator",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
  };
});
