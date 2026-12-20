/*
 * Pago de prueba de punta a punta con x402, en Base Sepolia (testnet) o en Base (mainnet).
 *
 *   npm run pay:wallet                  crea una wallet de prueba y guarda su llave en .env.local
 *   npm run pay:test                    paga una llamada a /v1/cron en la API desplegada
 *   npm run pay:test -- eol             paga una llamada a otra herramienta
 *   npm run pay:test -- cron --url http://localhost:8787
 *   npm run pay:test -- --sign-only     hace todo (402, firma) menos mandar el pago; no gasta nada
 *   npm run pay:test -- --mainnet       paga con USDC REAL en Base; sin esta opción solo paga en testnet
 *
 * La wallet solo necesita USDC de Base Sepolia (faucet: https://faucet.circle.com). No necesita
 * ETH: con el esquema "exact" el pago es una firma (EIP-3009) y el facilitador paga el gas.
 *
 * En mainnet la misma wallet necesita USDC real en Base (unos centavos bastan), tampoco ETH.
 *
 * Protecciones: sin --mainnet solo paga en Base Sepolia; con --mainnet solo paga en Base. Nunca más
 * de 0.01 USDC por llamada. La llave privada vive en .env.local (excluido de git) y el script nunca
 * la imprime. Es una wallet de pruebas: no le dejes más que unos centavos.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { createPublicClient, erc20Abi, formatUnits, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base as baseMainnet, baseSepolia } from "viem/chains";

const ENV_FILE = ".env.local";
const KEY_NAME = "TEST_PAYER_PRIVATE_KEY";
const DEFAULT_URL = "https://agent-utils.tblabs.workers.dev";
const MAX_ATOMIC = 10_000n; // 0.01 USDC (6 decimales)

const args = process.argv.slice(2);
const MAINNET = args.includes("--mainnet");
const NET = MAINNET
  ? { id: "eip155:8453", name: "Base (mainnet, USDC REAL)", chain: baseMainnet, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", explorer: "https://basescan.org" }
  : { id: "eip155:84532", name: "Base Sepolia (testnet)", chain: baseSepolia, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", explorer: "https://sepolia.basescan.org" };
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
// Un error esperado termina el proceso sin process.exit(): en Windows, salir a la fuerza con
// conexiones HTTP abiertas hace que Node aborte con "Assertion failed".
class Fail extends Error {}
const fail = (msg: string): never => {
  throw new Fail(msg);
};
process.on("uncaughtException", (err) => {
  console.error(`\n✗ ${err instanceof Fail ? err.message : (err.stack ?? err)}`);
  process.exitCode = 1;
});

function readKey(): `0x${string}` | undefined {
  if (!existsSync(ENV_FILE)) return undefined;
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = line.match(new RegExp(`^\\s*${KEY_NAME}\\s*=\\s*"?(0x[0-9a-fA-F]{64})"?\\s*$`));
    if (m) return m[1] as `0x${string}`;
  }
  return undefined;
}

const chain = createPublicClient({ chain: NET.chain, transport: http() });
const usdcBalance = (address: `0x${string}`) =>
  chain.readContract({ address: NET.usdc as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [address] });

// ---------------------------------------------------------------------------------------------
// npm run pay:wallet

if (args.includes("--new-wallet")) {
  if (readKey()) fail(`${ENV_FILE} ya tiene ${KEY_NAME}. Bórrala a mano si de verdad quieres otra wallet.`);
  const key = generatePrivateKey();
  const prefix = existsSync(ENV_FILE) && !readFileSync(ENV_FILE, "utf8").endsWith("\n") ? "\n" : "";
  writeFileSync(ENV_FILE, `${prefix}# Wallet SOLO de prueba (Base Sepolia). No le mandes fondos reales.\n${KEY_NAME}=${key}\n`, { flag: "a" });
  console.log(`Wallet de prueba creada; la llave quedó en ${ENV_FILE} (excluido de git).`);
  console.log(`\nDirección: ${privateKeyToAccount(key).address}`);
  console.log(`\nSiguiente paso: pide USDC de Base Sepolia para esa dirección en https://faucet.circle.com`);
  console.log(`y luego corre: npm run pay:test`);
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------
// npm run pay:test [-- herramienta] [--url URL]

const key = readKey() ?? fail(`No encontré ${KEY_NAME} en ${ENV_FILE}. Crea una wallet de prueba con: npm run pay:wallet`);
const account = privateKeyToAccount(key);
const apiBase = (flag("--url") ?? DEFAULT_URL).replace(/\/$/, "");
const tool = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--url") ?? "cron";

console.log(`Wallet de prueba: ${account.address}`);
const before = await usdcBalance(account.address);
console.log(`Red: ${NET.name}`);
console.log(`Saldo: ${formatUnits(before, 6)} USDC`);
const signOnly = args.includes("--sign-only");
if (before === 0n && !signOnly)
  fail(MAINNET ? "La wallet no tiene USDC en Base. Mándale unos centavos por la red Base y vuelve a intentar." : "La wallet no tiene USDC de Base Sepolia. Pídelo en https://faucet.circle.com y vuelve a intentar.");

// 1) Entrada de ejemplo de la herramienta, desde la demo gratuita.
const demo = await fetch(`${apiBase}/v1/demo/${tool}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
if (!demo.ok) fail(`La demo de "${tool}" respondió ${demo.status}: ${await demo.text()}`);
const input = ((await demo.json()) as { sample_input: unknown }).sample_input;

// 2) Llamada sin pago: debe responder 402 con los requisitos de pago.
const endpoint = `${apiBase}/v1/${tool}`;
const call = (extra: Record<string, string> = {}) =>
  fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "x-free-quota": "skip", ...extra },
    body: JSON.stringify(input),
  });
const first = await call();
if (first.status !== 402) fail(`Esperaba 402 y llegó ${first.status}: ${await first.text()}`);

const http402 = new x402HTTPClient(registerExactEvmScheme(new x402Client(), { signer: account }));
const firstBody = await first.json().catch(() => undefined);
const required = http402.getPaymentRequiredResponse((h) => first.headers.get(h), firstBody);
const offer = required.accepts[0] ?? fail("El 402 no trae opciones de pago.");
console.log(`\n402 recibido: ${offer.amount} unidades (${formatUnits(BigInt(offer.amount), 6)} USDC) en ${offer.network} → ${offer.payTo}`);

if (required.accepts.some((a) => a.network !== NET.id))
  fail(`Esta corrida solo paga en ${NET.name} (${NET.id}); la API pide ${offer.network}.${MAINNET ? "" : " Para pagar en mainnet usa --mainnet."}`);
if (required.accepts.some((a) => BigInt(a.amount) > MAX_ATOMIC)) fail(`El precio supera el tope de 0.01 USDC por llamada.`);

// 3) Firmar el pago y repetir la llamada.
const payload = await http402.createPaymentPayload(required);
if (signOnly) {
  const header = http402.encodePaymentSignatureHeader(payload);
  console.log(`\nPago firmado (${Object.keys(header).join(", ")}, ${Object.values(header)[0]?.length ?? 0} caracteres). --sign-only: no se envió.`);
  console.log(`\n✓ El flujo funciona hasta la firma. Sin --sign-only se paga de verdad (${MAINNET ? "USDC REAL" : "USDC de testnet"}).`);
  process.exit(0);
}
const paid = await call(http402.encodePaymentSignatureHeader(payload));
const text = await paid.text();
console.log(`\nRespuesta con pago: HTTP ${paid.status}`);
console.log(text.length > 600 ? `${text.slice(0, 600)}…` : text);
if (!paid.ok) fail("El pago no se aceptó (ver la respuesta arriba).");

try {
  const settle = http402.getPaymentSettleResponse((h) => paid.headers.get(h));
  console.log(`\nLiquidación: ${settle.success ? "ok" : "falló"} · tx ${settle.transaction}`);
  if (settle.transaction) console.log(`${NET.explorer}/tx/${settle.transaction}`);
} catch {
  console.log("\n(La respuesta no trae el encabezado de liquidación.)");
}

// El saldo en cadena puede tardar unos segundos en reflejar la transferencia.
await new Promise((r) => setTimeout(r, 4000));
const after = await usdcBalance(account.address);
console.log(`\nSaldo después: ${formatUnits(after, 6)} USDC (−${formatUnits(before - after, 6)})`);
console.log("\n✓ Pago de prueba completado.");
