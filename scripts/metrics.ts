/**
 * Reporte de métricas: lee la base D1 de producción (agent-utils-metrics) y cuadra los cobros con
 * las transferencias de USDC que llegaron a la wallet en Base.
 *
 *   npm run metrics                       últimos 7 días
 *   npm run metrics -- --days 30          últimos 30 días
 *   npm run metrics -- --workers-plan paid   cuenta USD 5 al mes del plan de pago de Workers
 *   npm run metrics -- --no-chain         sin cuadre con la cadena
 *   npm run metrics -- --no-save          no guarda copia en privado/metricas/
 *
 * Necesita la sesión de wrangler (npx wrangler login). Guarda una copia del reporte en
 * privado/metricas/AAAA-MM-DD.md, que está excluido de git porque son ingresos.
 */
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbiItem, type Address } from "viem";
import { base } from "viem/chains";

const DB = "agent-utils-metrics";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const DOMAIN_USD_MONTH = 1; // agent-utils.dev, unos USD 12 al año
const CDP_FREE_SETTLEMENTS = 1000; // por mes
const CDP_FEE_USD = 0.001; // por liquidación después de las gratuitas
const UNITS = 1_000_000; // USDC tiene 6 decimales
// RPC público de Base para leer las transferencias. mainnet.base.org limita mucho eth_getLogs;
// publicnode acepta rangos de 50,000 bloques. Se puede cambiar con METRICS_RPC_URL.
const RPC_URL = process.env.METRICS_RPC_URL ?? "https://base-rpc.publicnode.com";

// --- Argumentos ----------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const days = Math.max(1, Number(option("days", "7")) || 7);
const workersUsdMonth = option("workers-plan", "free") === "paid" ? 5 : 0;

// --- Configuración del Worker ----------------------------------------------------
const toml = readFileSync("wrangler.toml", "utf8");
const wallet = (toml.match(/^WALLET_ADDRESS\s*=\s*"(0x[0-9a-fA-F]{40})"/m)?.[1] ?? "").toLowerCase();
if (!wallet) throw new Error("No encontré WALLET_ADDRESS en wrangler.toml");
// Wallets propias: no cuentan como compradores externos. Se pueden sumar más con METRICS_OWN_WALLETS.
const ownWallets = new Set(
  [wallet, "0x99984BBcDBD18C39446ABDd56dd8DAdD32A50D34", ...(process.env.METRICS_OWN_WALLETS ?? "").split(",")]
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean),
);
const ownList = [...ownWallets].map((w) => `'${w.replace(/[^0-9a-fx]/g, "")}'`).join(",");

const since = new Date(Date.now() - days * 86_400_000).toISOString();
const today = new Date().toISOString().slice(0, 10);

// --- D1 --------------------------------------------------------------------------
function query<T>(sql: string): T[] {
  const out = execSync(`npx wrangler d1 execute ${DB} --remote --json --command "${sql.replace(/\s+/g, " ").replace(/"/g, '\\"')}"`, {
    encoding: "utf8",
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = JSON.parse(out.slice(out.indexOf("["))) as { results: T[] }[];
  return parsed[0]?.results ?? [];
}

const ext = `(outcome = 'paid' AND payer NOT IN (${ownList}))`;

type ToolRow = { tool: string; total: number; free: number; unpaid: number; invalid: number; error: number; demo: number; paid_ext: number; paid_own: number; rev_ext: number; rev_own: number; mcp: number };
const perTool = query<ToolRow>(`
  SELECT tool,
    COUNT(*) AS total,
    SUM(outcome = 'free' AND channel != 'demo') AS free,
    SUM(outcome = 'unpaid_402') AS unpaid,
    SUM(outcome = 'invalid') AS invalid,
    SUM(outcome = 'error') AS error,
    SUM(channel = 'demo') AS demo,
    SUM(${ext}) AS paid_ext,
    SUM(outcome = 'paid' AND NOT ${ext}) AS paid_own,
    SUM(CASE WHEN ${ext} THEN amount ELSE 0 END) AS rev_ext,
    SUM(CASE WHEN outcome = 'paid' AND NOT ${ext} THEN amount ELSE 0 END) AS rev_own,
    SUM(channel = 'mcp') AS mcp
  FROM calls WHERE ts >= '${since}' GROUP BY tool ORDER BY total DESC`);

// Liquidaciones que pagan comisión: las que pasan de 1,000 en su mes (cuenta todas, también las propias).
type FeeRow = { tool: string; fees: number };
const feeRows = query<FeeRow>(`
  SELECT tool, COUNT(*) AS fees FROM (
    SELECT tool, ts, ROW_NUMBER() OVER (PARTITION BY substr(ts, 1, 7) ORDER BY id) AS n
    FROM calls WHERE outcome = 'paid'
  ) WHERE ts >= '${since}' AND n > ${CDP_FREE_SETTLEMENTS} GROUP BY tool`);
const feesByTool = new Map(feeRows.map((r) => [r.tool, r.fees * CDP_FEE_USD]));

type BuyerRow = { payer: string; calls: number; days: number; amount: number };
const buyers = query<BuyerRow>(`
  SELECT payer, COUNT(*) AS calls, COUNT(DISTINCT substr(ts, 1, 10)) AS days, SUM(amount) AS amount
  FROM calls WHERE ts >= '${since}' AND ${ext} GROUP BY payer ORDER BY amount DESC`);

const paidTx = query<{ tx: string; amount: number }>(`SELECT tx, amount FROM calls WHERE ts >= '${since}' AND outcome = 'paid' AND tx IS NOT NULL`);

// --- Cálculos --------------------------------------------------------------------
const usd = (units: number) => units / UNITS;
const fmt = (n: number, d = 3) => `USD ${n.toFixed(d)}`;
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "—");

const totalCalls = perTool.reduce((s, r) => s + r.total, 0);
const infraUsd = ((workersUsdMonth + DOMAIN_USD_MONTH) * days) / 30;
const totals = { revExt: 0, revOwn: 0, fees: 0, infra: 0, net: 0 };

const toolLines = perTool.map((r) => {
  const revExt = usd(r.rev_ext);
  const fees = feesByTool.get(r.tool) ?? 0;
  const infra = totalCalls > 0 ? (infraUsd * r.total) / totalCalls : 0;
  const net = revExt - fees - infra;
  totals.revExt += revExt;
  totals.revOwn += usd(r.rev_own);
  totals.fees += fees;
  totals.infra += infra;
  totals.net += net;
  const unpaid = r.free + r.unpaid + r.demo + r.invalid + r.error;
  return `| ${r.tool} | ${r.total} | ${r.mcp} | ${unpaid} (gratis ${r.free}, 402 ${r.unpaid}, demo ${r.demo}, inválidas ${r.invalid}, error ${r.error}) | ${r.paid_ext} | ${r.paid_own} | ${fmt(revExt)} | ${fmt(fees + infra)} | ${fmt(net)} |`;
});

const repeatBuyers = buyers.filter((b) => b.days >= 2).length;
const costPerCall = totalCalls > 0 ? (totals.fees + infraUsd) / totalCalls : 0;

// --- Cuadre con la cadena -------------------------------------------------------
async function chainCheck(): Promise<string[]> {
  const client = createPublicClient({ chain: base, transport: http(RPC_URL, { retryCount: 3 }) });
  const latest = await client.getBlock();
  // El ritmo de bloques de Base cambia (hoy ~0.2 s), así que el bloque inicial se busca por fecha.
  const target = BigInt(Math.floor(Date.parse(since) / 1000));
  // Acota la búsqueda con el ritmo de los últimos 100,000 bloques (el RPC no sirve bloques muy viejos).
  const sample = await client.getBlock({ blockNumber: latest.number - 100_000n });
  const secPerBlock = Number(latest.timestamp - sample.timestamp) / 100_000;
  const back = BigInt(Math.ceil((Number(latest.timestamp - target) / secPerBlock) * 1.5)) + 1_000n;
  let lo = latest.number > back ? latest.number - back : 0n;
  let hi = latest.number;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    const block = await client.getBlock({ blockNumber: mid });
    if (block.timestamp < target) lo = mid + 1n;
    else hi = mid;
  }
  const from = lo;
  const event = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
  const logs: { tx: string; from: string; value: bigint }[] = [];
  const step = 49_999n;
  for (let start = from; start <= latest.number; start += step + 1n) {
    const end = start + step > latest.number ? latest.number : start + step;
    const chunk = await client.getLogs({ address: USDC_BASE, event, args: { to: wallet as Address }, fromBlock: start, toBlock: end });
    for (const l of chunk) logs.push({ tx: l.transactionHash, from: l.args.from!.toLowerCase(), value: l.args.value! });
  }
  const chainUnits = logs.reduce((s, l) => s + Number(l.value), 0);
  const d1Units = paidTx.reduce((s, r) => s + r.amount, 0);
  const d1Set = new Set(paidTx.map((r) => r.tx.toLowerCase()));
  const chainSet = new Set(logs.map((l) => l.tx.toLowerCase()));
  const onlyChain = logs.filter((l) => !d1Set.has(l.tx.toLowerCase()));
  const onlyD1 = paidTx.filter((r) => !chainSet.has(r.tx.toLowerCase()));
  const lines = [
    `- Entradas de USDC a la wallet en Base: **${logs.length}**, por **${fmt(usd(chainUnits))}**.`,
    `- Cobros registrados en D1 (incluye los propios): **${paidTx.length}**, por **${fmt(usd(d1Units))}**.`,
  ];
  lines.push(
    onlyChain.length === 0 && onlyD1.length === 0
      ? "- **Cuadra:** cada cobro registrado está en la cadena y viceversa."
      : `- **No cuadra:** ${onlyChain.length} entradas en la cadena sin registro en D1 (pueden ser depósitos o pagos de antes de activar las métricas) y ${onlyD1.length} registros sin transferencia en la cadena.`,
  );
  for (const l of onlyChain.slice(0, 10)) lines.push(`  - Solo en la cadena: ${l.tx} (${fmt(usd(Number(l.value)))} de ${l.from})`);
  for (const r of onlyD1.slice(0, 10)) lines.push(`  - Solo en D1: ${r.tx}`);
  return lines;
}

let chainLines: string[] = ["- Omitido (--no-chain)."];
if (!flag("no-chain")) {
  try {
    chainLines = await chainCheck();
  } catch (err) {
    chainLines = [`- No se pudo leer la cadena: ${(err as Error).message.split("\n")[0]}`];
  }
}

// --- Reporte ---------------------------------------------------------------------
const report = [
  `# Métricas de Agent Utils: últimos ${days} días`,
  "",
  `Generado el ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Periodo desde ${since.slice(0, 10)}. Fuente: D1 \`${DB}\` y USDC en Base.`,
  "",
  "## Resumen",
  "",
  "| Métrica | Valor |",
  "|---|---|",
  `| Llamadas totales | ${totalCalls} |`,
  `| Llamadas que no pagan | ${perTool.reduce((s, r) => s + r.free + r.unpaid + r.demo + r.invalid + r.error, 0)} |`,
  `| Llamadas pagadas externas | ${perTool.reduce((s, r) => s + r.paid_ext, 0)} |`,
  `| Llamadas pagadas propias (pruebas) | ${perTool.reduce((s, r) => s + r.paid_own, 0)} |`,
  `| Compradores únicos externos | ${buyers.length} |`,
  `| Tasa de repetición (pagaron en 2 o más días) | ${pct(repeatBuyers, buyers.length)} (${repeatBuyers} de ${buyers.length}) |`,
  `| Ingresos externos | ${fmt(totals.revExt)} |`,
  `| Comisiones de Coinbase | ${fmt(totals.fees)} |`,
  `| Infraestructura prorrateada | ${fmt(infraUsd)} (Workers USD ${workersUsdMonth}/mes + dominio USD ${DOMAIN_USD_MONTH}/mes) |`,
  `| Costo por llamada | ${fmt(costPerCall, 5)} |`,
  `| **Margen neto** | **${fmt(totals.revExt - totals.fees - infraUsd)}** (${pct(totals.revExt - totals.fees - infraUsd, totals.revExt)} de los ingresos externos) |`,
  "",
  "## Por herramienta",
  "",
  "| Herramienta | Llamadas | De ellas por MCP | No pagan | Pagadas externas | Pagadas propias | Ingresos externos | Costos | Margen neto |",
  "|---|---|---|---|---|---|---|---|---|",
  ...(toolLines.length ? toolLines : ["| — | 0 | 0 | 0 | 0 | 0 | USD 0.000 | USD 0.000 | USD 0.000 |"]),
  "",
  "Los costos fijos (Workers y dominio) se reparten según las llamadas de cada herramienta. Las comisiones de Coinbase se asignan a la herramienta de cada liquidación que pasó de 1,000 en su mes.",
  "",
  "## Compradores externos",
  "",
  ...(buyers.length
    ? ["| Wallet | Llamadas | Días con compra | Pagado |", "|---|---|---|---|", ...buyers.map((b) => `| ${b.payer} | ${b.calls} | ${b.days} | ${fmt(usd(b.amount))} |`)]
    : ["Ninguno en el periodo."]),
  "",
  "## Cuadre con la cadena",
  "",
  ...chainLines,
  "",
].join("\n");

console.log(report);
if (!flag("no-save")) {
  mkdirSync("privado/metricas", { recursive: true });
  const file = `privado/metricas/${today}.md`;
  writeFileSync(file, report);
  console.error(`Guardado en ${file}`);
}
