import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Las pruebas corren dentro de workerd, el mismo runtime de producción.
// Así detectamos librerías que no funcionan en Workers antes de desplegar.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
    }),
  ],
});
