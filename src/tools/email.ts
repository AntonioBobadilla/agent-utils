import { z } from "zod";
import { DISPOSABLE_META_KEY, disposableShardKey } from "../data/disposable-shards";
import { defineTool } from "../core/registry";
import { fetchWithTimeout, isPrivateHost, kvCached, mapLimit } from "./shared";

/*
 * #6 Validación de email: sintaxis, registros MX (DNS sobre HTTPS de Cloudflare) y dominios
 * desechables (lista en KV, ver src/data/disposable-shards.ts).
 *
 * Los correos no se guardan: en KV solo quedan resultados de DNS por dominio.
 * Veredicto:
 *   invalid → sintaxis mala, el dominio no existe (NXDOMAIN) o declara que no recibe correo (MX nulo, RFC 7505).
 *   risky   → desechable, sin MX (solo entrega implícita por registro A) o DNS sin respuesta.
 *   ok      → lo demás. No garantiza que el buzón exista: eso requiere hablar SMTP con el servidor.
 */

const DOH_URL = "https://cloudflare-dns.com/dns-query";
const TTL_DNS = 24 * 3600;

type Mx = "mx" | "no_mx" | "null_mx" | "nxdomain";
type MxLookup = { mx: Mx; checked_at: string };

const LOCAL_ATOM = /^[\p{L}\p{N}!#$%&'*+/=?^_`{|}~-]+$/u;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Devuelve el dominio en ASCII (punycode) y en minúsculas, o null si la dirección no es válida. */
function parseAddress(email: string): { domain: string } | null {
  if (email.length > 254) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const rawDomain = email.slice(at + 1);
  if (local.length > 64 || !local.split(".").every((part) => LOCAL_ATOM.test(part))) return null;
  let domain: string;
  try {
    domain = new URL(`http://${rawDomain}`).hostname; // convierte dominios internacionales a punycode
  } catch {
    return null;
  }
  if (domain !== rawDomain.toLowerCase() && !/[^\x00-\x7f]/.test(rawDomain)) return null; // el URL lo cambió: traía algo raro
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  const tld = labels[labels.length - 1]!;
  if (!/^[a-z]{2,63}$/.test(tld) && !tld.startsWith("xn--")) return null;
  if (isPrivateHost(domain)) return null;
  return { domain };
}

async function lookupMx(domain: string): Promise<Mx | undefined> {
  try {
    const res = await fetchWithTimeout(`${DOH_URL}?name=${encodeURIComponent(domain)}&type=MX`, { headers: { accept: "application/dns-json" } });
    if (!res.ok) return undefined;
    const d = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    if (d.Status === 3) return "nxdomain";
    if (d.Status !== 0) return undefined; // SERVFAIL u otro: no sabemos
    const mx = (d.Answer ?? []).filter((a) => a.type === 15).map((a) => a.data.trim());
    if (mx.length === 0) return "no_mx";
    if (mx.every((r) => /^0\s+\.$/.test(r))) return "null_mx";
    return "mx";
  } catch {
    return undefined;
  }
}

/** true/false si la lista está cargada; null si no lo está. Revisa el dominio y sus dominios padre. */
async function isDisposable(domain: string, env: { AGENT_KV: KVNamespace }, shardCache: Map<string, Promise<Set<string> | null>>) {
  const labels = domain.split(".");
  const candidates = labels.slice(0, -1).map((_, i) => labels.slice(i).join(".")); // a.b.c.com → a.b.c.com, b.c.com, c.com
  for (const candidate of candidates) {
    const key = disposableShardKey(candidate);
    let shard = shardCache.get(key);
    if (!shard) {
      shard = env.AGENT_KV.get<string[]>(key, "json").then((list) => (list ? new Set(list) : null));
      shardCache.set(key, shard);
    }
    const set = await shard;
    if (set?.has(candidate)) return true;
  }
  return false;
}

export const emailTool = defineTool({
  slug: "email",
  mcpName: "validate_emails",
  title: "Email validation",
  description:
    "Validates email addresses in batch: syntax, MX records and disposable domains. Emails are not stored. Use it before sending or saving contact lists.",
  priceUsd: 0.002,
  mcpGroup: "web",
  tags: ["email", "validation", "mx", "disposable"],
  input: z.object({ emails: z.array(z.string().trim().min(1).max(320)).min(1).max(100) }),
  output: z.object({
    results: z.array(
      z.object({
        email: z.string(),
        valid_syntax: z.boolean(),
        domain: z.string().nullable(),
        has_mx: z.boolean().nullable().describe("Null when DNS did not answer."),
        disposable: z.boolean().nullable().describe("Null when the disposable-domain list is not available."),
        verdict: z.enum(["ok", "risky", "invalid"]),
        reason: z.string().nullable().describe("Why the verdict is not 'ok'."),
        dns_checked_at: z.string().nullable().describe("When the MX records were looked up (cached up to 24 hours)."),
      }),
    ),
    sources: z.object({
      dns: z.string(),
      disposable_list: z.string().nullable().describe("Version of the disposable-domain list, or null if not loaded."),
    }),
  }),
  example: {
    input: { emails: ["ana@gmail.com", "temp@mailinator.com", "ana@@gmail"] },
    output: {
      results: [
        { email: "ana@gmail.com", valid_syntax: true, domain: "gmail.com", has_mx: true, disposable: false, verdict: "ok", reason: null, dns_checked_at: "2026-12-20T16:00:00.000Z" },
        { email: "temp@mailinator.com", valid_syntax: true, domain: "mailinator.com", has_mx: true, disposable: true, verdict: "risky", reason: "disposable_domain", dns_checked_at: "2026-12-20T16:00:00.000Z" },
        { email: "ana@@gmail", valid_syntax: false, domain: null, has_mx: null, disposable: null, verdict: "invalid", reason: "invalid_syntax", dns_checked_at: null },
      ],
      sources: { dns: "Cloudflare DNS over HTTPS (cloudflare-dns.com)", disposable_list: "disposable-email-domains@1.0.62" },
    },
  },
  async run({ emails }, ctx) {
    const listMeta = await ctx.env.AGENT_KV.get<{ source?: string }>(DISPOSABLE_META_KEY, "json");
    const listLoaded = listMeta !== null;
    const parsed = emails.map((email) => ({ email, addr: parseAddress(email) }));

    // Un DNS y una revisión de lista por dominio, aunque se repita en el lote.
    const domains = [...new Set(parsed.flatMap((p) => (p.addr ? [p.addr.domain] : [])))];
    const shardCache = new Map<string, Promise<Set<string> | null>>();
    const info = new Map<string, { mx: Mx | undefined; checkedAt: string | null; disposable: boolean | null }>();
    await mapLimit(domains, 8, async (domain) => {
      const [{ value }, disposable] = await Promise.all([
        kvCached<MxLookup>(ctx, `mx:${domain}`, TTL_DNS, async () => {
          const mx = await lookupMx(domain);
          return mx ? { mx, checked_at: new Date().toISOString() } : undefined;
        }),
        listLoaded ? isDisposable(domain, ctx.env, shardCache) : Promise.resolve(null),
      ]);
      info.set(domain, { mx: value?.mx, checkedAt: value?.checked_at ?? null, disposable });
    });

    const results = parsed.map(({ email, addr }) => {
      if (!addr) {
        return { email, valid_syntax: false, domain: null, has_mx: null, disposable: null, verdict: "invalid" as const, reason: "invalid_syntax", dns_checked_at: null };
      }
      const { mx, checkedAt, disposable } = info.get(addr.domain)!;
      const has_mx = mx === undefined ? null : mx === "mx";
      const base = { email, valid_syntax: true, domain: addr.domain, has_mx, disposable, dns_checked_at: checkedAt };
      if (mx === "nxdomain") return { ...base, verdict: "invalid" as const, reason: "domain_not_found" };
      if (mx === "null_mx") return { ...base, verdict: "invalid" as const, reason: "domain_accepts_no_mail" };
      if (disposable) return { ...base, verdict: "risky" as const, reason: "disposable_domain" };
      if (mx === "no_mx") return { ...base, verdict: "risky" as const, reason: "no_mx_records" };
      if (mx === undefined) return { ...base, verdict: "risky" as const, reason: "dns_unavailable" };
      return { ...base, verdict: "ok" as const, reason: null };
    });
    return {
      results,
      sources: {
        dns: "Cloudflare DNS over HTTPS (cloudflare-dns.com)",
        disposable_list: listLoaded ? (listMeta.source ?? "disposable-email-domains") : null,
      },
    };
  },
});
