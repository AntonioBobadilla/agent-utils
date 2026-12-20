import type { Env } from "../env";

/*
 * Configuración del facilitador x402.
 *
 * - Testnet: el facilitador público de x402.org, sin autenticación.
 * - Mainnet: el de Coinbase (CDP), https://api.cdp.coinbase.com/platform/v2/x402, que pide un JWT
 *   firmado con la llave de API de CDP en cada llamada (verify, settle, supported).
 *
 * El paquete oficial @coinbase/x402 solo arma ese JWT con @coinbase/cdp-sdk (zod 3, dependencias de
 * Node). Aquí se firma igual con WebCrypto, que existe en Workers: mismas claims y encabezados que
 * generateJwt() del SDK de CDP 1.65 (ES256 con llave PEM PKCS#8, o EdDSA con llave Ed25519 en base64).
 */

export const CDP_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402";

type AuthHeaders = { verify?: Record<string, string>; settle?: Record<string, string>; supported?: Record<string, string> };
export interface FacilitatorConfig {
  url: `${string}://${string}`;
  createAuthHeaders?: () => Promise<AuthHeaders>;
}

export function facilitatorConfig(env: Env): FacilitatorConfig {
  const url = env.FACILITATOR_URL as `${string}://${string}`;
  if (!env.CDP_API_KEY_ID || !env.CDP_API_KEY_SECRET) return { url };
  const { host, pathname } = new URL(url);
  const base = pathname.replace(/\/$/, "");
  const keyId = env.CDP_API_KEY_ID;
  const secret = env.CDP_API_KEY_SECRET;
  return {
    url,
    createAuthHeaders: async () => {
      const header = async (method: string, path: string) => ({
        Authorization: `Bearer ${await cdpJwt({ keyId, secret, method, host, path: `${base}/${path}` })}`,
      });
      return {
        verify: await header("POST", "verify"),
        settle: await header("POST", "settle"),
        supported: await header("GET", "supported"),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// JWT de CDP

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const b64urlJson = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));
const fromBase64 = (s: string) => Uint8Array.from(atob(s.replace(/\s+/g, "")), (c) => c.charCodeAt(0));

type SigningKey = { alg: "ES256" | "EdDSA"; key: CryptoKey };

async function importCdpKey(secret: string): Promise<SigningKey> {
  // Los secretos a veces llegan con "\n" literales en vez de saltos de línea.
  const text = secret.replace(/\\n/g, "\n").trim();
  if (text.includes("BEGIN EC PRIVATE KEY")) {
    throw new Error("CDP key is in SEC1 format ('BEGIN EC PRIVATE KEY'); convert it to PKCS#8 ('BEGIN PRIVATE KEY') or use an Ed25519 key.");
  }
  if (text.includes("BEGIN PRIVATE KEY")) {
    const der = fromBase64(text.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, ""));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    return { alg: "ES256", key };
  }
  const raw = fromBase64(text);
  if (raw.length !== 64) throw new Error("CDP key must be a PEM EC key or a base64 Ed25519 key (64 bytes: seed + public key).");
  const jwk = { kty: "OKP", crv: "Ed25519", d: b64url(raw.subarray(0, 32)), x: b64url(raw.subarray(32)) };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
  return { alg: "EdDSA", key };
}

const keyCache = new Map<string, Promise<SigningKey>>();

/** JWT (Bearer) para una petición a la API de CDP. Vigencia de 120 s, como el SDK oficial. */
export async function cdpJwt(opts: { keyId: string; secret: string; method: string; host: string; path: string; now?: number }): Promise<string> {
  let signing = keyCache.get(opts.secret);
  if (!signing) {
    signing = importCdpKey(opts.secret);
    keyCache.set(opts.secret, signing);
    signing.catch(() => keyCache.delete(opts.secret));
  }
  const { alg, key } = await signing;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const header = { alg, kid: opts.keyId, typ: "JWT", nonce };
  const claims = { sub: opts.keyId, iss: "cdp", uris: [`${opts.method} ${opts.host}${opts.path}`], iat: now, nbf: now, exp: now + 120 };
  const signingInput = `${b64urlJson(header)}.${b64urlJson(claims)}`;
  const algorithm = alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "Ed25519" };
  // WebCrypto devuelve la firma ECDSA como r||s (64 bytes), el formato que pide JWS.
  const signature = await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(signature)}`;
}
