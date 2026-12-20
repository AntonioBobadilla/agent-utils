import type { Env } from "./env";
import { syncEol } from "./tools/eol";
import { syncModels } from "./tools/llm-models";

/**
 * Sincronización diaria (Cron Trigger). Copia a KV los datos que usan las herramientas,
 * para responder sin llamar a terceros en cada petición.
 *
 *   - #5 Modelos LLM: https://models.dev/api.json (MIT)                 → KV "data:models"
 *   - #7 Versiones EOL: https://endoflife.date/api/v1/products/full (MIT) → KV "data:eol"
 * No va aquí:
 *   - #6 Dominios desechables: cambian con cada versión del paquete disposable-email-domains,
 *        así que se cargan con `npm run data:disposable` (ver scripts/build-disposable-kv.ts).
 *
 * Cada fuente se sincroniza por separado: si una falla, las demás siguen y se conserva el dato anterior.
 */
export async function runDailySync(env: Env): Promise<void> {
  const jobs: [string, () => Promise<unknown>][] = [
    ["models", () => syncModels(env)],
    ["eol", () => syncEol(env)],
  ];
  const results = await Promise.allSettled(jobs.map(([, job]) => job()));
  results.forEach((r, i) => {
    if (r.status === "rejected") console.error(`[sync] ${jobs[i]![0]} failed`, r.reason);
  });
  await env.AGENT_KV.put("meta:last_sync", new Date().toISOString());
}
