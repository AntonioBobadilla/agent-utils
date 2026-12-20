/** Bindings y variables del Worker (ver wrangler.toml). */
export interface Env {
  AGENT_KV: KVNamespace;
  /** Red de cobro en formato CAIP-2, p. ej. "eip155:84532" (Base Sepolia) o "eip155:8453" (Base). */
  X402_NETWORK: string;
  FACILITATOR_URL: string;
  /** Wallet pública que recibe los USDC. */
  WALLET_ADDRESS: string;
  SERVICE_NAME: string;
  PUBLIC_BASE_URL: string;
  MAX_BODY_BYTES: string;
}
