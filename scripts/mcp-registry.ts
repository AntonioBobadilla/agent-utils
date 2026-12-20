/*
 * Publica los dos servidores MCP (/mcp/dev y /mcp/web) en el registro oficial de MCP
 * (https://registry.modelcontextprotocol.io) con autenticación por dominio (HTTP).
 *
 *   npm run mcp:key                 crea la llave Ed25519 del registro (privada en .env.local)
 *                                   e imprime la prueba pública para MCP_REGISTRY_AUTH
 *   npm run mcp:publish -- --dry    muestra los server.json sin publicar
 *   npm run mcp:publish             publica (o actualiza) los dos servidores
 *
 * El registro comprueba que https://<dominio>/.well-known/mcp-registry-auth tenga la llave pública
 * y que el timestamp esté firmado con la privada. El nombre queda en el espacio del dominio al revés:
 * agent-utils.dev → dev.agent-utils/…  Para publicar una versión nueva, sube "version" en package.json.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const ENV_FILE = ".env.local";
const KEY_NAME = "MCP_REGISTRY_PRIVATE_KEY";
const REGISTRY = "https://registry.modelcontextprotocol.io";
const DOMAIN = "agent-utils.dev";
const BASE_URL = `https://${DOMAIN}`;
const NAMESPACE = DOMAIN.split(".").reverse().join(".");
const SCHEMA = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
const VERSION = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;

// Descripciones de máximo 100 caracteres (límite del esquema del registro).
const SERVERS = [
  {
    name: `${NAMESPACE}/dev-tools`,
    title: "Agent Utils: dev tools",
    description: "Pay-per-call dev utilities for agents: cron, EOL, packages, linters, Unicode, LLM model IDs.",
    url: `${BASE_URL}/mcp/dev`,
  },
  {
    name: `${NAMESPACE}/web-tools`,
    title: "Agent Utils: web tools",
    description: "Pay-per-call web utilities for agents: natural-language dates, robots.txt checks, email checks.",
    url: `${BASE_URL}/mcp/web`,
  },
];

const args = process.argv.slice(2);
class Fail extends Error {}
const fail = (msg: string): never => {
  throw new Fail(msg);
};
process.on("uncaughtException", (err) => {
  console.error(`\n✗ ${err instanceof Fail ? err.message : (err.stack ?? err)}`);
  process.exitCode = 1;
});

function readKey(): string | undefined {
  if (!existsSync(ENV_FILE)) return undefined;
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = line.match(new RegExp(`^\\s*${KEY_NAME}\\s*=\\s*"?([0-9a-fA-F]{64})"?\\s*$`));
    if (m) return m[1];
  }
  return undefined;
}

// Ed25519 en PKCS#8: prefijo fijo de 16 bytes + semilla de 32 bytes.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const privateKeyFromSeed = (seedHex: string) =>
  createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, "hex")]), format: "der", type: "pkcs8" });
const proofRecord = (seedHex: string) => {
  const spki = createPublicKey(privateKeyFromSeed(seedHex)).export({ format: "der", type: "spki" });
  return `v=MCPv1; k=ed25519; p=${spki.subarray(-32).toString("base64")}`;
};

// ---------------------------------------------------------------------------------------------
// npm run mcp:key

if (args.includes("--new-key")) {
  if (readKey()) fail(`${ENV_FILE} ya tiene ${KEY_NAME}. Bórrala a mano si de verdad quieres otra llave.`);
  const { privateKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("hex");
  const prefix = existsSync(ENV_FILE) && !readFileSync(ENV_FILE, "utf8").endsWith("\n") ? "\n" : "";
  writeFileSync(ENV_FILE, `${prefix}# Llave del registro oficial de MCP (dominio ${DOMAIN}).\n${KEY_NAME}=${seed}\n`, { flag: "a" });
  console.log(`Llave creada; la privada quedó en ${ENV_FILE} (excluido de git).`);
  console.log(`\nPon esto en wrangler.toml como MCP_REGISTRY_AUTH y despliega:\n${proofRecord(seed)}`);
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------
// npm run mcp:publish [-- --dry]

const seed = readKey() ?? fail(`No encontré ${KEY_NAME} en ${ENV_FILE}. Créala con: npm run mcp:key`);
const expected = proofRecord(seed);

const docs = SERVERS.map((s) => ({
  $schema: SCHEMA,
  name: s.name,
  title: s.title,
  description: s.description,
  version: VERSION,
  websiteUrl: BASE_URL,
  remotes: [{ type: "streamable-http", url: s.url }],
}));
for (const d of docs) if (d.description.length > 100) fail(`La descripción de ${d.name} pasa de 100 caracteres.`);

if (args.includes("--dry")) {
  console.log(JSON.stringify(docs, null, 2));
  process.exit(0);
}

// 1) La prueba pública debe estar servida en el dominio.
const served = (await (await fetch(`${BASE_URL}/.well-known/mcp-registry-auth`)).text()).trim();
if (served !== expected) fail(`${BASE_URL}/.well-known/mcp-registry-auth no coincide con la llave.\nEsperado: ${expected}\nServido:  ${served}`);

// 2) Cambiar el timestamp firmado por un token del registro. El registro solo acepta ±15 s, así que
//    se usa su propia hora (encabezado Date) en vez del reloj local, que puede ir desfasado.
const probe = await fetch(`${REGISTRY}/v0/servers?limit=1`);
const serverDate = Date.parse(probe.headers.get("date") ?? "");
const now = Number.isNaN(serverDate) ? new Date() : new Date(serverDate);
const timestamp = now.toISOString().replace(/\.\d{3}Z$/, "Z");
const signed = sign(null, Buffer.from(timestamp), privateKeyFromSeed(seed)).toString("hex");
const auth = await fetch(`${REGISTRY}/v0/auth/http`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify({ domain: DOMAIN, timestamp, signed_timestamp: signed }),
});
const authBody = await auth.text();
if (!auth.ok) fail(`El registro rechazó la autenticación (${auth.status}): ${authBody}`);
const token = (JSON.parse(authBody) as { registry_token?: string }).registry_token ?? fail("El registro no devolvió registry_token.");
console.log(`Autenticado como ${DOMAIN} (espacio ${NAMESPACE}/*).`);

// 3) Publicar cada servidor.
for (const doc of docs) {
  const res = await fetch(`${REGISTRY}/v0.1/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(doc),
  });
  const text = await res.text();
  console.log(`\n${doc.name} ${doc.version}: HTTP ${res.status}`);
  console.log(text.length > 500 ? `${text.slice(0, 500)}…` : text);
  if (!res.ok) process.exitCode = 1;
}
