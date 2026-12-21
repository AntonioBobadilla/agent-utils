import type { FreeQuota } from "./core/quota";

/** Bindings y variables del Worker (ver wrangler.toml). */
export interface Env {
  AGENT_KV: KVNamespace;
  /** Contador de la cuota gratuita, un objeto por IP. */
  QUOTA?: DurableObjectNamespace<FreeQuota>;
  /** Límite de peticiones a /v1/demo/* por IP y por minuto. */
  DEMO_LIMITER?: RateLimit;
  /** Red de cobro en formato CAIP-2, p. ej. "eip155:84532" (Base Sepolia) o "eip155:8453" (Base). */
  X402_NETWORK: string;
  FACILITATOR_URL: string;
  /** Wallet pública que recibe los USDC. */
  WALLET_ADDRESS: string;
  SERVICE_NAME: string;
  PUBLIC_BASE_URL: string;
  MAX_BODY_BYTES: string;
  /** Llave de API de CDP para el facilitador de Coinbase (mainnet). Secretos: wrangler secret put. */
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  /** Prueba de dominio del registro oficial de MCP ("v=MCPv1; k=ed25519; p=…"); es pública. */
  MCP_REGISTRY_AUTH?: string;
  /** Token de verificación de dominio de Glama, servido en /.well-known/glama.json; es público. */
  GLAMA_CLAIM?: string;
  /** Base D1 de métricas: una fila por llamada (ver migrations/ y scripts/metrics.ts). */
  METRICS?: D1Database;
  /** Llamadas gratis al día por IP a las herramientas de pago. "0" la desactiva. */
  FREE_CALLS_PER_DAY?: string;
}
