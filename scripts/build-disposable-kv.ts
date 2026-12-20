/*
 * Genera dist/disposable-kv.json para cargar la lista de dominios desechables a KV:
 *
 *   npm run data:disposable          (genera el archivo y lo sube a KV remoto)
 *
 * Se corre con Node 22.18+ (ejecuta TypeScript sin compilar). Repetirlo cuando se actualice
 * el paquete disposable-email-domains.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DISPOSABLE_META_KEY, DISPOSABLE_SHARDS, shardDomains } from "../src/data/disposable-shards.ts";

const require = createRequire(import.meta.url);
const pkgDir = require.resolve("disposable-email-domains/package.json").replace(/package\.json$/, "");
const domains: string[] = JSON.parse(readFileSync(`${pkgDir}index.json`, "utf8"));
const wildcard: string[] = JSON.parse(readFileSync(`${pkgDir}wildcard.json`, "utf8"));
const version: string = JSON.parse(readFileSync(`${pkgDir}package.json`, "utf8")).version;

// Los comodines cubren cualquier subdominio; la herramienta ya revisa los dominios padre,
// así que basta con incluirlos en la misma lista.
const all = new Set([...domains, ...wildcard].map((d) => d.trim().toLowerCase()).filter(Boolean));
const shards = shardDomains(all);

const entries = [...shards].map(([key, list]) => ({ key, value: JSON.stringify(list.sort()) }));
entries.push({
  key: DISPOSABLE_META_KEY,
  value: JSON.stringify({ count: all.size, shards: DISPOSABLE_SHARDS, source: `disposable-email-domains@${version}`, loaded_at: new Date().toISOString() }),
});

mkdirSync("dist", { recursive: true });
writeFileSync("dist/disposable-kv.json", JSON.stringify(entries));
const biggest = Math.max(...entries.map((e) => e.value.length));
console.log(`${all.size} dominios en ${shards.size} llaves (la más grande: ${Math.round(biggest / 1024)} KB) → dist/disposable-kv.json`);
