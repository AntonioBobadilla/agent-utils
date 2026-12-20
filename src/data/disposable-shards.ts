/*
 * Reparto de la lista de dominios desechables en KV.
 *
 * La lista (disposable-email-domains, MIT) tiene ~120,000 dominios y pesa 2.4 MB. No se
 * empaqueta en el Worker: se reparte en 64 llaves de KV (~35 KB cada una) y cada consulta lee
 * solo la llave que le toca. La usan el Worker (src/tools/email.ts) y el script de carga
 * (scripts/build-disposable-kv.ts), por eso este archivo no importa nada.
 */

export const DISPOSABLE_SHARDS = 64;
export const DISPOSABLE_META_KEY = "disposable:meta";

/** FNV-1a de 32 bits: estable, rápido y sin dependencias. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function disposableShardKey(domain: string): string {
  return `disposable:${String(fnv1a(domain.toLowerCase()) % DISPOSABLE_SHARDS).padStart(2, "0")}`;
}

/** Agrupa los dominios por llave de KV. */
export function shardDomains(domains: Iterable<string>): Map<string, string[]> {
  const shards = new Map<string, string[]>();
  for (const raw of domains) {
    const d = raw.trim().toLowerCase();
    if (!d) continue;
    const key = disposableShardKey(d);
    const list = shards.get(key) ?? [];
    list.push(d);
    shards.set(key, list);
  }
  return shards;
}
