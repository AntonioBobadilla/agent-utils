import { describe, expect, it } from "vitest";
import { CDP_FACILITATOR_URL, cdpJwt, facilitatorConfig } from "../src/core/facilitator";
import type { Env } from "../src/env";

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const decode = (part: string) => JSON.parse(new TextDecoder().decode(fromB64url(part)));

/** Llave EC P-256 de prueba en PEM PKCS#8, como la que entrega el portal de CDP. */
async function ecKey() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const der = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64(der).match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;
  return { pem, publicKey: pair.publicKey };
}

/** Llave Ed25519 de prueba en el formato de CDP: base64 de semilla (32 bytes) + llave pública (32 bytes). */
async function edKey() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const raw = new Uint8Array([...fromB64url(jwk.d!), ...fromB64url(jwk.x!)]);
  return { secret: b64(raw), publicKey: pair.publicKey };
}

async function verify(jwt: string, publicKey: CryptoKey, alg: "ES256" | "EdDSA") {
  const [h, p, s] = jwt.split(".");
  const algorithm = alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "Ed25519" };
  return crypto.subtle.verify(algorithm, publicKey, fromB64url(s!), new TextEncoder().encode(`${h}.${p}`));
}

const request = { keyId: "organizations/org/apiKeys/key", method: "POST", host: "api.cdp.coinbase.com", path: "/platform/v2/x402/verify", now: 1_798_000_000_000 };

describe("JWT de CDP para el facilitador de mainnet", () => {
  it("firma con una llave EC (PEM) en ES256 y la firma se verifica", async () => {
    const { pem, publicKey } = await ecKey();
    const jwt = await cdpJwt({ ...request, secret: pem });
    const [h, p] = jwt.split(".");
    expect(decode(h!)).toMatchObject({ alg: "ES256", kid: request.keyId, typ: "JWT" });
    expect(decode(h!).nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(decode(p!)).toEqual({
      sub: request.keyId,
      iss: "cdp",
      uris: ["POST api.cdp.coinbase.com/platform/v2/x402/verify"],
      iat: 1_798_000_000,
      nbf: 1_798_000_000,
      exp: 1_798_000_120,
    });
    expect(await verify(jwt, publicKey, "ES256")).toBe(true);
  });

  it("acepta la llave con '\\n' literales, como suele quedar al pegarla en un secreto", async () => {
    const { pem, publicKey } = await ecKey();
    const jwt = await cdpJwt({ ...request, secret: pem.replace(/\n/g, "\\n") });
    expect(await verify(jwt, publicKey, "ES256")).toBe(true);
  });

  it("firma con una llave Ed25519 (base64) en EdDSA y la firma se verifica", async () => {
    const { secret, publicKey } = await edKey();
    const jwt = await cdpJwt({ ...request, secret });
    expect(decode(jwt.split(".")[0]!).alg).toBe("EdDSA");
    expect(await verify(jwt, publicKey, "EdDSA")).toBe(true);
  });

  it("rechaza llaves en formato SEC1 o inválidas con un mensaje claro", async () => {
    await expect(cdpJwt({ ...request, secret: "-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----" })).rejects.toThrow(/PKCS#8/);
    await expect(cdpJwt({ ...request, secret: "bm90LWEta2V5" })).rejects.toThrow(/Ed25519/);
  });
});

describe("configuración del facilitador", () => {
  const base = { FACILITATOR_URL: CDP_FACILITATOR_URL } as Env;

  it("sin llaves de CDP no manda autenticación (facilitador de testnet)", () => {
    expect(facilitatorConfig({ ...base, FACILITATOR_URL: "https://x402.org/facilitator" })).toEqual({ url: "https://x402.org/facilitator" });
  });

  it("con llaves de CDP firma verify, settle y supported con su método y ruta", async () => {
    const { secret } = await edKey();
    const cfg = facilitatorConfig({ ...base, CDP_API_KEY_ID: "key-id", CDP_API_KEY_SECRET: secret });
    const headers = await cfg.createAuthHeaders!();
    const uri = (h: Record<string, string> | undefined) => decode(h!.Authorization!.replace("Bearer ", "").split(".")[1]!).uris[0];
    expect(uri(headers.verify)).toBe("POST api.cdp.coinbase.com/platform/v2/x402/verify");
    expect(uri(headers.settle)).toBe("POST api.cdp.coinbase.com/platform/v2/x402/settle");
    expect(uri(headers.supported)).toBe("GET api.cdp.coinbase.com/platform/v2/x402/supported");
  });
});
