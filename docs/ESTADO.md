# Estado del proyecto

Última actualización: 21 de diciembre de 2026.

## Resumen

Agent Utils es un portafolio de 10 micro-herramientas para agentes de IA. Cada llamada se cobra con **x402** (USDC en Base), y todo corre en **un solo Cloudflare Worker**.

**Fase actual:** lanzado; en operación y medición. La construcción terminó, la API cobra dinero real en Base mainnet y el primer pago real ya se liquidó. Está publicada en el registro oficial de MCP, en Glama (fichas reclamadas), en LobeHub y en x402-list.com. El código es público en GitHub. A partir de aquí solo se hace mantenimiento (seguridad y dependencias) y publicación en canales; no se agregan herramientas hasta que haya datos de uso.

Falta confirmar que el cron diario corre en el plan gratuito y que la API aparezca en los catálogos x402 (Bazaar y Agentic.Market).

**Ingresos al 20-dic-2026:** solo el pago de prueba de 0.002 USDC hecho por el propio dueño. Todavía no hay pagadores externos, lo esperado el día del lanzamiento.

| | |
|---|---|
| API | https://agent-utils.dev (respaldo: https://agent-utils.tblabs.workers.dev) |
| Red de cobro | Base mainnet (`eip155:8453`), USDC |
| Facilitador | Coinbase (CDP), `https://api.cdp.coinbase.com/platform/v2/x402` |
| Precio | USD 0.01 (paquetes y email, lotes de hasta 100), USD 0.005 (permiso de rastreo, EOL y modelos LLM, lotes de hasta 50) y USD 0.002 (las otras 5) |
| Wallet que cobra | `0x80E09369882126BaAbb5c7C2C1E044eCBd510717` (Rabby, propia) |
| Servidores MCP | `https://agent-utils.dev/mcp/dev` y `https://agent-utils.dev/mcp/web` |
| Registro oficial de MCP | `dev.agent-utils/dev-tools` y `dev.agent-utils/web-tools` (versión 0.1.0) |
| Pruebas | 90, todas pasan (`npm test`, dentro de workerd) |
| Código | https://github.com/AntonioBobadilla/agent-utils (público, licencia MIT) |
| LobeHub | https://lobehub.com/mcp/antoniobobadilla-agent-utils (`/mcp/dev`) |
| Glama | https://glama.ai/mcp/connectors/dev.agent-utils/dev-tools y `/web-tools` (reclamadas) |
| x402-list.com | https://x402-list.com/services/agent-utils (aprobada el 21-dic-2026) |

## Herramientas

Precios por llamada desde el 21-dic-2026: USD 0.01 para paquetes y email (lotes de hasta 100), USD 0.005 para permiso de rastreo, EOL y modelos LLM (lotes de hasta 50) y USD 0.002 para las demás. Todas tienen una demo gratuita en `POST /v1/demo/:tool`.

| # | Endpoint | Herramienta MCP | Servidor MCP | Qué hace |
|---|---|---|---|---|
| 1 | `/v1/cron` | `cron_next_runs` | dev | Próximas ejecuciones de una expresión cron en una zona horaria |
| 2 | `/v1/natural-date` | `parse_natural_date` | web | Fechas en lenguaje natural (inglés y español) a ISO 8601 |
| 3 | `/v1/crawl-permission` | `check_crawl_permission` | web | Si robots.txt permite rastrear una URL, con crawl-delay y señales de exclusión de IA |
| 4 | `/v1/packages` | `check_packages` | dev | Estado de paquetes de npm y PyPI por lote |
| 5 | `/v1/llm-models` | `check_llm_models` | dev | Si un ID de modelo LLM existe y está activo (datos de models.dev) |
| 6 | `/v1/email` | `validate_emails` | web | Sintaxis, registros MX y dominios desechables, por lote |
| 7 | `/v1/eol` | `check_eol_versions` | dev | Versiones de runtimes, frameworks y bases de datos al final de su soporte (endoflife.date) |
| 8 | `/v1/hidden-unicode` | `scan_hidden_unicode` | dev | Caracteres invisibles e instrucciones ocultas en texto |
| 9 | `/v1/github-actions-lint` | `lint_github_actions` | dev | Linter de seguridad para workflows de GitHub Actions |
| 10 | `/v1/postgres-rls-lint` | `lint_postgres_rls` | dev | Linter de RLS para SQL de Postgres y Supabase |

Endpoints gratuitos: `/`, `/health`, `/openapi.json`, `/llms.txt`, `/v1/demo/:tool`, `/.well-known/mcp-registry-auth` y `/.well-known/glama.json`.

`GET /v1/:tool` sin pago responde el mismo 402 que el `POST` (precio, red y wallet), para que los directorios que sondean sin body vean las condiciones de pago. La herramienta solo se ejecuta con `POST`: un `GET` pagado recibe 405 y no se cobra.

## Cronología

Todo se hizo el 20 de diciembre de 2026.

1. **Núcleo y herramientas.** Se construyó el registro único de herramientas (`defineTool()`), del que salen el cobro x402, OpenAPI, `llms.txt`, MCP y la demo. Después se implementaron las 10 herramientas con sus pruebas.
2. **Repositorio git.** Se inicializó con la rama `main`, sin remoto.
3. **Funciones de producción:**
   - cuota gratuita de 100 llamadas al día por IP (después bajó a 15, ver el paso 19);
   - límite de 30 peticiones por minuto en la demo;
   - fuente y fecha en las respuestas que usan datos de terceros;
   - pruebas de punta a punta de MCP;
   - firma del JWT de Coinbase con WebCrypto.
4. **Despliegue en testnet.** Se creó el KV, se cargó la lista de dominios desechables (121,581) y se registró el subdominio `tblabs.workers.dev`.
5. **Primer pago en testnet.** Se pagaron 0.0005 USDC de prueba en Base Sepolia con el facilitador público de x402.org ([tx](https://sepolia.basescan.org/tx/0x4b766ab75d7d5a625c72e0f8e241d795e06e76b036bdb3bad2740057fced4a91)).
6. **Llaves de Coinbase.** Se probaron contra el facilitador de Coinbase en testnet. Rechazó pagos de 0.0005 (`amount_too_low`) y aceptó 0.001 ([tx](https://sepolia.basescan.org/tx/0x4f13b399206c722e32dcfd59a50253487c1918a0c11a752b567faf8cc696a265)).
7. **Precios.** Todas las herramientas subieron a USD 0.002.
8. **Wallet de cobro.** Se cambió la dirección de depósito de un exchange por una wallet propia (Rabby), probada en testnet ([tx](https://sepolia.basescan.org/tx/0x36bc4519fbfe1f0dfa23e31d5811265637410a30e4aa41cffb6e9710f35ddfa0)).
9. **Paso a mainnet.** Red Base y facilitador de Coinbase.
10. **Primer pago real.** 0.002 USDC en Base, de la wallet pagadora de prueba a la de Rabby, con el gas pagado por Coinbase ([tx](https://basescan.org/tx/0x2fcabae3f8d720b0265a2f0c0c6a35e6d7ae6ba96fb25d6a5fb44e0ed094190a)).
11. **Dominio propio.** Se compró `agent-utils.dev` en Cloudflare y se conectó al Worker.
12. **Registro oficial de MCP.** Se publicaron los dos servidores con autenticación por dominio.
13. **Historial limpio.** Se quitó el PDF del modelo de negocio del repositorio y de todo el historial de git.
14. **Repositorio público.** Se publicó en https://github.com/AntonioBobadilla/agent-utils con licencia MIT. Los commits están firmados con el correo privado de GitHub (`…@users.noreply.github.com`).
15. **LobeHub.** Se publicó la ficha de `/mcp/dev` con su CLI oficial `lhm`, ligada a la cuenta de GitHub del dueño. La segunda ficha (`/mcp/web`) fue rechazada: LobeHub acepta una por repositorio.
16. **Smithery descartado.** Ahora es parte de Arcade, que ya no acepta servidores de terceros.
17. **Glama.** Importó las dos fichas del registro oficial (estado Healthy) y se reclamaron por dominio, sirviendo el token de Glama en `/.well-known/glama.json`.
18. **x402-list.com.** Se agregó un 402 en `GET /v1/:tool` (mismas condiciones de pago; la herramienta solo se ejecuta con `POST`) para que los directorios que sondean sin body vean el precio. Se envió la solicitud: su sondeo encontró los 10 endpoints sin errores y quedó en revisión manual.
19. **Cuota gratuita de 15.** Bajó de 100 a 15 llamadas al día por IP en REST: 100 al día cubría el uso de un desarrollador con su propio agente sin que pagara nunca, y lo gratis no cuenta en los rankings de los directorios, que miden pagos en la cadena.
20. **Métricas.** Cada llamada a una herramienta (REST, demo y MCP) se guarda en la base D1 `agent-utils-metrics`, sin IPs. `npm run metrics` arma el reporte semanal y lo cuadra con las transferencias de USDC que llegan a la wallet en Base. Empezó a registrar el 21-dic-2026; el pago real del 20-dic aparece solo en la cadena.
21. **Métricas verificadas con un pago real (21-dic-2026).** Un pago de 0.002 USDC por `/v1/cron`, de la wallet pagadora de prueba a la de Rabby ([tx](https://basescan.org/tx/0xc30869cb4df718d5aaba8acf4772fd112be73d6fc44c160404dc71bb4c39ecf8)), quedó en D1 como `paid` con pagador, monto, transacción y red. El reporte lo contó como pago propio (no externo) y el cuadre con la cadena lo encontró en Base.
22. **Precios por lote (21-dic-2026).** Las herramientas que procesan lotes subieron: paquetes y email a USD 0.01, permiso de rastreo, EOL y modelos LLM a USD 0.005. Las demás siguen en USD 0.002. Se actualizó la ficha de LobeHub (versión 0.2.0); x402-list y Glama leen los precios directamente de la API.
23. **x402-list.com aprobada (21-dic-2026).** La ficha quedó publicada en https://x402-list.com/services/agent-utils. El revisor corrigió él mismo la descripción, de "$0.002 per call" a "from $0.002 to $0.01 per call", porque su sondeo ya veía los precios nuevos; no hubo que reenviar nada.

## Decisiones y por qué

| Decisión | Por qué |
|---|---|
| Un solo Worker para las 10 herramientas | El costo marginal de cada herramienta es casi cero y hay una sola base de código que mantener. |
| Facilitador de Coinbase en mainnet | El público de x402.org solo admite testnets (no `eip155:8453`). El de Coinbase da gratis las primeras 1,000 transacciones del mes y alimenta el x402 Bazaar. |
| USD 0.002 por llamada, igual para todas | Coinbase rechaza 0.0005 y cobra USD 0.001 por transacción después de 1,000 al mes; a 0.002 quedan 0.001 de margen. |
| Precios por lote: USD 0.01 (hasta 100 elementos) y USD 0.005 (hasta 50) | En x402-list, los servicios que cobran más de USD 10 al mes cobran USD 0.01 por llamada (mediana), 5 veces nuestro precio original. Un lote lleno sigue costando USD 0.0001 por elemento, y la comisión de Coinbase (USD 0.001) pasa de llevarse el 50% del precio a llevarse del 10% al 20%. |
| JWT de Coinbase firmado con WebCrypto | El paquete oficial depende del SDK completo de Coinbase (zod 3 y dependencias de Node), que no corre bien en Workers. |
| Wallet propia (Rabby) en lugar de la dirección de un exchange | Los exchanges no acreditan depósitos tan pequeños y pueden perderse; además, la dirección de un exchange queda ligada a una cuenta verificada. Los fondos se juntan en la wallet y se mandan al exchange de vez en cuando, por la red Base. |
| Dominio propio `agent-utils.dev` | Desacopla la URL de Cloudflare, evita los bloqueos que sufre `workers.dev` y fija el nombre en el registro oficial de MCP (`dev.agent-utils/…`). |
| Autenticación por dominio en el registro de MCP | El nombre queda ligado al dominio y no a una cuenta de GitHub, y se puede publicar sin iniciar sesión. |
| No pagar MCP.so | Ya no tiene opción gratuita (USD 69 o 99), y no se justifica con los ingresos esperados. |
| En LobeHub, la ficha de `/mcp/dev` | LobeHub acepta una sola ficha por repositorio; `/mcp/dev` tiene 7 de las 10 herramientas. |
| Licencia MIT | El negocio es cobrar por la API, no por el código; MIT atrae más a desarrolladores. |
| Commits con el correo privado de GitHub | Para que el repositorio público no muestre ningún correo real. El repositorio tiene configurada esa identidad localmente. |
| Cuota gratuita de 15 llamadas al día por IP | Alcanza para probar una herramienta con datos reales; el uso constante se cobra. Con 100 al día (unas 3,000 al mes por IP), el cliente esperado no habría pagado nunca. |
| Plan gratuito de Workers por ahora | En la prueba real, #5 y #7 funcionaron en el plan gratuito. Falta confirmar el cron diario. |

## Infraestructura y cuentas

Ninguna llave privada está en el repositorio.

| Qué | Dónde |
|---|---|
| Worker `agent-utils` | Cloudflare, subdominio `tblabs.workers.dev` y dominio `agent-utils.dev` |
| KV `AGENT_KV` | Índices de models.dev y endoflife.date, cachés, lista de dominios desechables |
| D1 `agent-utils-metrics` | Una fila por llamada: herramienta, canal, resultado, pagador, monto y transacción. Sin IPs. Tabla en `migrations/`; se aplica con `npm run db:migrate`. |
| Durable Object `FreeQuota` | Cuota gratuita por IP |
| Rate limit `DEMO_LIMITER` | 30 peticiones por minuto por IP en la demo |
| Cron diario | 09:17 UTC: sincroniza models.dev y endoflife.date |
| Llaves de Coinbase | Secretos del Worker `CDP_API_KEY_ID` y `CDP_API_KEY_SECRET` (llave Ed25519 sin permisos sobre ninguna cuenta) |
| Llave del registro de MCP | Privada en `.env.local` (`MCP_REGISTRY_PRIVATE_KEY`); la pública está en `wrangler.toml` (`MCP_REGISTRY_AUTH`) |
| Wallet pagadora de prueba | `0x99984BBcDBD18C39446ABDd56dd8DAdD32A50D34`, llave en `.env.local` (`TEST_PAYER_PRIVATE_KEY`). Le quedan unos 4.796 USDC en Base para pruebas (21-dic-2026). Solo para pruebas: su llave está en texto plano. |
| Wallet que cobra | `0x80E09369882126BaAbb5c7C2C1E044eCBd510717` (Rabby). Su frase de recuperación la guarda el dueño, fuera del proyecto. |
| Ficha de LobeHub | `directorios/lobehub/lhm.plugin.json`. La sesión de `lhm` se guarda en la computadora del dueño, no en el repositorio. |

## Directorios

| Directorio | Estado |
|---|---|
| Registro oficial de MCP | **Publicado**: `dev.agent-utils/dev-tools` y `dev.agent-utils/web-tools` |
| Glama | **Publicado y reclamado** el 20-dic-2026: https://glama.ai/mcp/connectors/dev.agent-utils/dev-tools y https://glama.ai/mcp/connectors/dev.agent-utils/web-tools. Importadas del registro oficial; reclamadas por dominio con `/.well-known/glama.json`. |
| x402 Bazaar | **Pendiente.** Se cataloga solo cuando Coinbase liquida pagos, y el 402 del `POST` trae el bloque `bazaar`. Revisado el 21-dic-2026, después de 2 pagos reales por `/v1/cron`: no aparece entre 52,027 recursos. Las 25 coincidencias con "agent-utils" son de otros servicios con el mismo nombre (por ejemplo `agent-utils.run402.com`), así que conviene buscar por `agent-utils.dev`. |
| Agentic.Market | **Pendiente**: toma su catálogo del Bazaar. |
| x402-list.com | **Publicado** el 21-dic-2026: https://x402-list.com/services/agent-utils (solicitud `f2053be4-41c0-4e89-8dab-4ea7c0aa20a2`). La descripción publicada ya trae los precios de $0.002 a $0.01. Uptime y precios los mide su sondeo; nombre, descripción, sitio, categoría y endpoints se cambian en https://x402-list.com/services/agent-utils/update con una prueba de dominio, y cada cambio pasa por revisión. |
| MCP.so | **No publicado**: solo tiene opciones de pago. |
| Smithery | **No aplica**: ahora es parte de Arcade, que ya no lista servidores de terceros. |
| LobeHub | **Publicado** el 20-dic-2026: https://lobehub.com/mcp/antoniobobadilla-agent-utils (`/mcp/dev`). Una ficha por repositorio, así que `/mcp/web` no tiene ficha propia. |

Hay al menos 5 proyectos más llamados "agent-utils" en el registro oficial, varios también de herramientas x402. Los listados se distinguen por el dominio.

## Pendientes

1. **Revisar el cron diario (21-dic-2026).** Después de las 09:17 UTC, `last_sync` en `/health` debe dejar de ser `null`. Si sigue en `null`, el plan gratuito no alcanza: contratar el de pago (unos USD 5 al mes) o cargar los índices desde local. Ver la sección del plan de pago en el [README](../README.md).
2. **Próximos días: revisar el x402 Bazaar y Agentic.Market.** Si después de unos días la API no aparece, investigar por qué; puede hacer falta más de un pago o un cambio en los metadatos.
3. **Próxima semana: actores de Apify** para las 2 o 3 herramientas con más uso.
4. **Métricas:** correr `npm run metrics` cada semana (el reporte se guarda en `privado/metricas/`) y hacer las revisiones a los 90 días (20-mar-2027), 6 meses y 12 meses del lanzamiento. En la de 90 días, si no hay pagadores externos, se ajustan descripciones y listados sin agregar herramientas.
5. **Actualizar los directorios cuando cambien las herramientas:** subir `version` en `package.json`, correr `npm run mcp:publish` y actualizar la ficha de LobeHub.

Hechos: repositorio público en GitHub, ficha en LobeHub, fichas reclamadas en Glama, solicitud enviada a x402-list.com y 402 en `GET` para los directorios (20-dic-2026); ficha de x402-list.com aprobada (21-dic-2026). Descartados: Smithery (ya no acepta servidores externos) y MCP.so (solo de pago).

## Limitaciones conocidas

- **#5 Modelos LLM:** models.dev no publica fechas de retiro, así que `retirement_date` siempre es `null`. Un modelo que ya no aparece sale como `unknown`.
- **#6 Email:** `ok` no garantiza que el buzón exista, porque no se habla SMTP con el servidor.
- **#10 RLS:** analiza un archivo a la vez. Si RLS se activa en otra migración, la tabla sale como faltante.
- **Plan gratuito de Workers:** límite de 50 subpeticiones por petición. Lotes grandes sin caché en #3, #4 y #6 pueden rebasarlo.
- **Cuota gratuita:** 15 llamadas al día por IP, solo en REST; en MCP todas las llamadas se cobran. Se cuenta por IP, así que un agente con IPs que cambian puede rebasarla.

## Operación

```
npm test                              # pruebas (siempre en testnet con el facilitador público)
npm run typecheck
npx wrangler deploy                   # despliega a agent-utils.dev
npm run pay:test -- --mainnet         # pago real de 0.002 USDC con la wallet pagadora de prueba
npm run pay:test -- --mainnet --sign-only   # el mismo flujo, sin pagar
npm run mcp:publish                   # publica en el registro oficial (subir "version" en package.json antes)
npm run metrics                       # reporte de métricas de 7 días (--days 30, --workers-plan paid, --no-chain)
npm run db:migrate                    # aplica las migraciones de D1 en producción
npm run data:disposable               # recarga la lista de dominios desechables en KV
npx @lobehub/market-cli plugin update --dir directorios/lobehub   # actualiza la ficha de LobeHub (pide lhm login)
```

**Notas prácticas:**
- **Reloj de la máquina:** el reloj local iba unos 34 segundos adelantado. El registro de MCP solo acepta ±15 s, así que `scripts/mcp-registry.ts` usa la hora del propio registro.
- **Faucet de Circle:** viene preseleccionada Arc Testnet. Para pruebas hay que elegir Base Sepolia.
- **Retiros a la wallet pagadora:** al mandar USDC desde un exchange hay que elegir la red **Base** y confirmar que el contrato del token termine en `…2913` (USDC oficial en Base).
