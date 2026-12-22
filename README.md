# Agent Utils

Portafolio de 10 micro-herramientas deterministas (las 10 implementadas) para agentes de IA, cobradas por uso con **x402** (USDC en Base), en **un solo Cloudflare Worker**.

**Desplegado (Base mainnet, USDC real, desde el 20-dic-2026):** https://agent-utils.dev (respaldo: https://agent-utils.tblabs.workers.dev). Cobra con el facilitador de Coinbase (CDP) a la wallet propia `0x80E09369882126BaAbb5c7C2C1E044eCBd510717` (Rabby).

**Estado, decisiones y pendientes:** [docs/ESTADO.md](docs/ESTADO.md).

## Arrancar en local

```bash
npm install          # si falla con "Cannot read properties of null (reading 'edgesOut')", usa: npx npm@11 install
npx wrangler kv namespace create AGENT_KV   # pega el id en wrangler.toml
# Pon tu wallet en wrangler.toml → WALLET_ADDRESS
npm run dev          # http://localhost:8787
npm test             # pruebas dentro de workerd (el runtime real)
npm run typecheck
```

Prueba rápida:

```bash
curl http://localhost:8787/                    # herramientas y precios
curl http://localhost:8787/llms.txt            # guía para agentes
curl -X POST http://localhost:8787/v1/demo/cron -H 'content-type: application/json' -d '{}'   # demo gratis
curl -i -X POST http://localhost:8787/v1/cron -H 'content-type: application/json' \
  -d '{"expression":"0 9 * * 1-5","timezone":"America/Mexico_City"}'                      # → 402 con PAYMENT-REQUIRED
```

## Pago de prueba

```
npm run pay:wallet                 # crea una wallet de prueba; la llave queda en .env.local (excluido de git)
npm run pay:test -- --sign-only    # 402 y firma, sin mandar el pago: no gasta nada
npm run pay:test                   # paga una llamada a /v1/cron en la API desplegada
npm run pay:test -- eol            # u otra herramienta; --url http://localhost:8787 para local
npm run pay:test -- --mainnet      # paga con USDC REAL en Base (la API desplegada está en mainnet)
```

La wallet solo necesita USDC de Base Sepolia (https://faucet.circle.com), no ETH: el pago es una firma y el facilitador paga el gas. Sin `--mainnet` el script solo paga en Base Sepolia, y con `--mainnet` solo en Base; nunca más de 0.01 USDC por llamada. Como la API desplegada ya está en mainnet, sin `--mainnet` el script se detiene antes de pagar; para probar en testnet hay que correr la API local (`npm run dev`, con `X402_NETWORK` y `FACILITATOR_URL` de testnet en `.dev.vars`) y usar `--url`. El script manda `x-free-quota: skip` para que la cuota gratuita no lo intercepte. En el faucet hay que elegir la red **Base Sepolia**: viene preseleccionada Arc Testnet.

## Estructura

```
src/
  index.ts            Rutas: gratuitas, /v1/:tool (validación → x402 → ejecución), MCP, cron diario
  env.ts              Bindings y variables
  sync.ts             Sincronización diaria a KV: models.dev y endoflife.date
  core/
    registry.ts       defineTool(): la fuente única de cada herramienta
    http.ts           Límite de body, validación Zod, formato de error, runTool()
    x402.ts           Middleware de pago + metadatos Bazaar, generados del registro
    facilitator.ts    Facilitador x402: x402.org en testnet, Coinbase (CDP) con JWT firmado en mainnet
    quota.ts          Cuota gratuita diaria por IP (Durable Object FreeQuota)
    discovery.ts      /, /openapi.json, /llms.txt, generados del registro
    mcp.ts            Dos servidores MCP sin estado: /mcp/dev y /mcp/web, con paidTool
  tools/
    index.ts          Lista de las 10 herramientas
    cron.ts           #1 Expresiones cron
    natural-date.ts   #2 Fechas en lenguaje natural (chrono-node, respeta horario de verano)
    llm-models.ts     #5 Modelos LLM (índice de models.dev en KV)
    crawl-permission.ts #3 Permiso de rastreo (robots.txt con caché de 24 h en KV)
    packages.ts       #4 Paquetes de npm y PyPI (caché de 1 h en KV)
    email.ts          #6 Validación de email (sintaxis, MX por DNS sobre HTTPS, desechables)
    eol.ts            #7 Versiones EOL (índice de endoflife.date en KV)
    hidden-unicode.ts #8 Unicode oculto
    github-actions-lint.ts #9 Linter de seguridad de GitHub Actions (workflows y acciones compuestas)
    postgres-rls-lint.ts   #10 Linter de RLS para Postgres/Supabase (solo el esquema public)
    shared.ts         Zona horaria, hora local ↔ UTC, caché en KV, fetch con tiempo límite, puntaje de linters
  data/
    disposable-shards.ts  Reparto de la lista de dominios desechables en 64 llaves de KV
scripts/
  build-disposable-kv.ts  Genera dist/disposable-kv.json para cargar esa lista
test/                 compat (librerías en workerd), app (endpoints y validación) y una por herramienta
```

**Regla clave:** el precio y la descripción de cada herramienta se escriben una sola vez en su `defineTool()`. El middleware x402, OpenAPI, `llms.txt`, MCP y la demo se generan de ahí, y una prueba verifica que los precios coincidan.

**Flujo de una petición de pago:** tamaño del body y validación primero (nadie paga por una petición inválida) → cuota gratuita → x402 → herramienta. x402 solo liquida el pago si la respuesta es exitosa, así que una respuesta con error (400, 500, 501) no cobra.

**Cuota gratuita:** `FREE_CALLS_PER_DAY` llamadas al día por IP (15 desde el 20-dic-2026, antes 100; `"0"` la desactiva) a cualquier herramienta de pago, sin wallet. Las respuestas traen `x-free-quota-limit` y `x-free-quota-remaining`; al agotarse, la petición recibe el 402 normal. Una petición que ya trae un pago x402, o el encabezado `x-free-quota: skip`, no gasta cuota y va directo al cobro. Solo aplica a REST: en MCP todas las llamadas se cobran.

**Demo:** `/v1/demo/:tool` tiene un límite de 30 peticiones por minuto por IP (binding `DEMO_LIMITER`); al pasarlo responde 429.

**Fuente y fecha:** las herramientas que consultan a terceros dicen de dónde sale el dato y cuándo se obtuvo (`source`/`data_as_of` en #5 y #7, `robots_fetched_at` en #3, `source`/`checked_at` en #4, `sources`/`dns_checked_at` en #6).

## Versiones verificadas (20 dic 2026)

| Paquete | Versión | Nota |
|---|---|---|
| hono | 4.13.x | `@x402/hono` todavía no soporta Hono 5 |
| @x402/hono, core, evm, extensions | 2.34.0 | Bazaar vía `@x402/extensions/bazaar` |
| @modelcontextprotocol/server | 2.4.0 exacta | La que pide el Agents SDK |
| agents (Cloudflare) | 0.37.x | `withX402` + `paidTool`, `createMcpHandler` sin estado |
| zod | 4.x | `z.toJSONSchema` para OpenAPI y Bazaar |
| vitest + @cloudflare/vitest-plugin | 5.x + 1.13 | `vitest-pool-workers` está deprecado |

Licencia del proyecto: MIT (ver `LICENSE`). Licencias de las dependencias: todas MIT o Apache-2.0. Fuentes de datos: models.dev (MIT), endoflife.date (MIT), disposable-email-domains (MIT).

## Notas de producción

- **Facilitador de mainnet (hecho el 20-dic-2026):** el de x402.org solo sirve para testnet. Para Base mainnet: crear una llave de API en el portal de CDP, guardarla con `npx wrangler secret put CDP_API_KEY_ID` y `npx wrangler secret put CDP_API_KEY_SECRET`, y en `wrangler.toml` poner `X402_NETWORK = "eip155:8453"` y `FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402"`. El JWT que pide CDP se firma con WebCrypto en `src/core/facilitator.ts` (mismo formato que el SDK oficial, sin depender de `@coinbase/x402` ni de `@coinbase/cdp-sdk`). Las llaves ya están guardadas como secretos del Worker, y el 20-dic-2026 se probaron contra CDP en Base Sepolia: un pago de 0.001 USDC se liquidó ([tx](https://sepolia.basescan.org/tx/0x4f13b399206c722e32dcfd59a50253487c1918a0c11a752b567faf8cc696a265)).
- **Precios contra CDP:**
  - CDP rechaza los pagos de 0.0005 USDC con `amount_too_low`; 0.001 sí pasa. Las cinco herramientas de 0.0005 (cron, fechas, Unicode oculto, modelos LLM, permiso de rastreo) no habrían podido cobrar con CDP a ese precio.
  - CDP cobra USD 0.001 por transacción después de las primeras 1,000 del mes ([precios](https://docs.cdp.coinbase.com/x402/seller/facilitator#pricing)). Con ese costo, una herramienta de 0.001 deja cero, y una de 0.002 deja la mitad.
  - Decisión del 21-dic-2026: las herramientas por lote suben a USD 0.01 (paquetes y email, hasta 100 elementos) y USD 0.005 (permiso de rastreo, EOL y modelos LLM, hasta 50). Las demás siguen en USD 0.002.
  - Decisión del 20-dic-2026: todas las herramientas cuestan USD 0.002 (antes 0.0005 a 0.002), lo que deja USD 0.001 por llamada después de la comisión de CDP. Con este precio el Worker ya usa el facilitador de CDP en mainnet.
- **Dominios desechables (#6):** la lista (~120,000 dominios) no se empaqueta en el Worker. Cárgala a KV con `npm run data:disposable` (necesita el ID real de KV) y repítelo al actualizar el paquete `disposable-email-domains`. Mientras no esté cargada, `disposable` sale `null`.
- **Plan de pago de Workers:** decisión pospuesta; ver la sección siguiente.
- **#5 Modelos LLM:** models.dev no publica fechas de retiro, así que `retirement_date` siempre es `null` y un modelo que ya no aparece sale como `unknown`, no como `retired`.
- ~~Pago real en mainnet~~ Hecho el 20-dic-2026: 0.002 USDC por `/v1/cron`, liquidado por el facilitador de CDP en Base ([tx](https://basescan.org/tx/0x2fcabae3f8d720b0265a2f0c0c6a35e6d7ae6ba96fb25d6a5fb44e0ed094190a)), de la wallet pagadora de prueba a la de Rabby. A la pagadora le quedan unos 4.80 USDC para más pruebas.
- ~~Probar un pago real de punta a punta en Base Sepolia~~ Hecho el 20 dic 2026: 0.0005 USDC por `/v1/cron`, tx `0x4b766ab75d7d5a625c72e0f8e241d795e06e76b036bdb3bad2740057fced4a91`.

## Métricas

Cada llamada a una herramienta (REST, demo y MCP) se guarda en la base D1 `agent-utils-metrics` (`src/core/metrics.ts`): herramienta, canal, resultado (`paid`, `free`, `unpaid_402`, `invalid`, `error`), pagador, monto, transacción y tiempo de respuesta. No se guardan IPs. La escritura va en segundo plano y un fallo nunca afecta la respuesta.

```
npm run metrics                       # últimos 7 días
npm run metrics -- --days 30          # últimos 30 días
npm run metrics -- --workers-plan paid   # cuenta USD 5 al mes de Workers
npm run metrics -- --no-chain         # sin cuadre con la cadena
```

El reporte da, en total y por herramienta: llamadas, llamadas que no pagan (gratis, 402, demo, inválidas, errores), llamadas pagadas externas y propias, compradores únicos externos, tasa de repetición (compradores que pagaron en 2 o más días), ingresos, comisiones de Coinbase (USD 0.001 por liquidación después de 1,000 al mes), infraestructura prorrateada, costo por llamada y margen neto. Al final cuadra los cobros con las transferencias de USDC que llegaron a la wallet en Base (RPC público de publicnode; se cambia con `METRICS_RPC_URL`). Las wallets propias (la que cobra y la pagadora de prueba) no cuentan como compradores; se pueden sumar más con `METRICS_OWN_WALLETS`. Cada reporte se guarda en `privado/metricas/AAAA-MM-DD.md`, excluido de git.

Verificado el 21-dic-2026 con un pago real de 0.002 USDC ([tx](https://basescan.org/tx/0xc30869cb4df718d5aaba8acf4772fd112be73d6fc44c160404dc71bb4c39ecf8)): quedó registrado como `paid` y el cuadre lo encontró en la cadena. El pago real del 20-dic-2026 es anterior a las métricas, así que en los reportes que incluyan ese día aparece como "solo en la cadena".

## Directorios

| Directorio | Estado | Cómo |
|---|---|---|
| Registro oficial de MCP | Publicado el 20-dic-2026: `dev.agent-utils/dev-tools` y `dev.agent-utils/web-tools`, versión 0.1.0 | `npm run mcp:publish`, con autenticación por dominio: la llave privada está en `.env.local` y la pública se sirve en `/.well-known/mcp-registry-auth` (`MCP_REGISTRY_AUTH` en `wrangler.toml`). Para publicar cambios, subir `version` en `package.json` y repetir. |
| x402 Bazaar | Pendiente de que aparezca | Se cataloga solo cuando el facilitador de CDP liquida pagos; el 402 ya trae el bloque `bazaar`. El 20-dic-2026, tras el primer pago real, aún no aparecía. |
| Agentic.Market | Pendiente | Toma su catálogo del Bazaar. |
| Glama | Publicado y reclamado | https://glama.ai/mcp/connectors/dev.agent-utils/dev-tools y https://glama.ai/mcp/connectors/dev.agent-utils/web-tools (sección Connectors). Se importan solas del registro oficial. Se reclamaron por dominio: el Worker sirve el token `GLAMA_CLAIM` en `/.well-known/glama.json`; no hay que quitarlo. |
| MCP.so | No publicado | Ya no tiene opción gratuita: USD 69 o 99, en un solo pago (20-dic-2026). |
| Smithery | No aplica | Ahora es parte de Arcade, una plataforma empresarial con catálogo propio; ya no acepta servidores de terceros. |
| LobeHub | Publicado | https://lobehub.com/mcp/antoniobobadilla-agent-utils (servidor `/mcp/dev`, 7 herramientas). LobeHub acepta una sola ficha por repositorio, así que `/mcp/web` no tiene ficha propia. La ficha vive en `directorios/lobehub/lhm.plugin.json`; para actualizarla: `npx @lobehub/market-cli plugin update --dir directorios/lobehub` (pide `lhm login`). |
| x402-list.com | Publicado | https://x402-list.com/services/agent-utils, aprobada el 21-dic-2026. Se envió el 20-dic-2026 por su API (`POST https://x402-list.com/api/v1/submit`, gratis con dominio propio). Los precios los toma de la API; nombre, descripción, sitio, categoría y endpoints se cambian en https://x402-list.com/services/agent-utils/update con una prueba de dominio. Sondea cada 5 a 15 minutos con `GET` sin pago, por eso `GET /v1/:tool` responde 402. |

## Decisión pospuesta: plan de pago de Workers

**Estado (20 dic 2026):** se decidió seguir en el plan gratuito por ahora y contratar el de pago (unos USD 5 al mes) más adelante. La API ya está en mainnet desde el 20-dic-2026 y sigue en el plan gratuito, así que esta decisión ya no puede esperar mucho: hay que verificar que el cron diario corra (`last_sync` en `/health`).

**Prueba real (20 dic 2026, desplegado en el plan gratuito):** con KV vacío, la primera llamada a #5 y a #7 descargó los datos, armó el índice y respondió bien (unos 1 s cada una); `data:models` y `data:eol` quedaron en KV. O sea, el límite de CPU no se aplicó como se esperaba en esta prueba. Falta ver si el cron diario corre bien (revisar `last_sync` en `/health` después de las 09:17 UTC) y si se mantiene con más tráfico. Lo de abajo era la estimación previa.

**Qué no funciona en el plan gratuito:**

- **CPU del cron (afecta a #5 y #7):** la sincronización descarga y procesa ~7 MB de JSON de models.dev y ~3 MB de endoflife.date. Solo armar el índice de models.dev tarda ~25 ms en Node, y el plan gratuito da 10 ms de CPU por invocación. Lo esperado es que el cron falle. Si KV queda vacío, las herramientas intentan descargar los datos en la primera llamada, lo que también rebasa el límite: #5 y #7 responderían con error hasta que haya datos en KV.
- **Subpeticiones por petición (afecta a #3, #4 y #6):** el plan gratuito permite 50. Sin caché, #6 con 100 dominios distintos, #4 con 100 paquetes o #3 con 50 sitios pueden rebasarlo. La caché en KV lo reduce en llamadas repetidas. El plan de pago tiene un límite mucho mayor; confirmar la cifra vigente en la documentación de Cloudflare.

Las otras herramientas (#1, #2, #8, #9 y #10) no llaman a terceros y funcionan igual en ambos planes. Las pruebas (`npm test`) corren en local y no dependen del plan.

**Alternativas si se quiere seguir en el plan gratuito más tiempo:**

- Cargar los índices de #5 y #7 a KV desde la máquina local con un script, como ya se hace con los dominios desechables, y quitar la sincronización del cron.
- Bajar los máximos por lote de #3, #4 y #6 para no pasar de 50 subpeticiones.

**Cuándo decidir:** en cuanto se sepa si el cron diario corre (ver `last_sync` en `/health`); la API ya está en mainnet.
