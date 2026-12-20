# Agent Utils

Portafolio de 10 micro-herramientas deterministas (las 10 implementadas) para agentes de IA, cobradas por uso con **x402** (USDC en Base), en **un solo Cloudflare Worker**.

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

**Flujo de una petición de pago:** tamaño del body y validación primero (nadie paga por una petición inválida) → x402 → herramienta. x402 solo liquida el pago si la respuesta es exitosa, así que una respuesta con error (400, 500, 501) no cobra.

## Versiones verificadas (20 dic 2026)

| Paquete | Versión | Nota |
|---|---|---|
| hono | 4.13.x | `@x402/hono` todavía no soporta Hono 5 |
| @x402/hono, core, evm, extensions | 2.34.0 | Bazaar vía `@x402/extensions/bazaar` |
| @modelcontextprotocol/server | 2.4.0 exacta | La que pide el Agents SDK |
| agents (Cloudflare) | 0.37.x | `withX402` + `paidTool`, `createMcpHandler` sin estado |
| zod | 4.x | `z.toJSONSchema` para OpenAPI y Bazaar |
| vitest + @cloudflare/vitest-plugin | 5.x + 1.13 | `vitest-pool-workers` está deprecado |

Licencias: todas MIT o Apache-2.0. Fuentes de datos: models.dev (MIT), endoflife.date (MIT), disposable-email-domains (MIT).

## Pendientes antes de producción

- **Facilitador de mainnet:** el de x402.org solo sirve para testnet. Para Base mainnet hay que usar el de Coinbase (CDP) con `CDP_API_KEY_ID` y `CDP_API_KEY_SECRET` como secretos (`wrangler secret put`). El paquete `@coinbase/x402` usa zod 3 y el SDK de CDP: verificar que corra en Workers o llamar al facilitador por HTTP con sus encabezados de autenticación.
- **Dominios desechables (#6):** la lista (~120,000 dominios) no se empaqueta en el Worker. Cárgala a KV con `npm run data:disposable` (necesita el ID real de KV) y repítelo al actualizar el paquete `disposable-email-domains`. Mientras no esté cargada, `disposable` sale `null`.
- **Límite de subpeticiones:** el plan gratuito permite 50 por petición. #6 con 100 dominios distintos, #4 con 100 paquetes o #3 con 50 sitios pueden rebasarlo en frío (la caché en KV lo reduce). El plan de pago tiene un límite mucho mayor; confirmar la cifra vigente en la documentación de Cloudflare antes de lanzar.
- **Plan de Workers para el cron:** la sincronización descarga y procesa ~7 MB de JSON de models.dev y ~3 MB de endoflife.date. En Node el puro armado del índice tarda ~25 ms, así que casi seguro rebasa los 10 ms de CPU del plan gratuito; hará falta el plan de pago (USD 5 al mes) o mover el procesamiento fuera del Worker.
- **#5 Modelos LLM:** models.dev no publica fechas de retiro, así que `retirement_date` siempre es `null` y un modelo que ya no aparece sale como `unknown`, no como `retired`.
- Probar un pago real de punta a punta en Base Sepolia con una wallet de prueba.
