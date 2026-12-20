import type { z } from "zod";
import type { Env } from "../env";

/**
 * Registro único de herramientas.
 *
 * Cada herramienta se declara UNA vez aquí (nombre, precio, esquemas, descripción y ejemplo).
 * De este registro se generan:
 *   - la configuración del middleware x402 (precio por ruta),
 *   - /openapi.json, /llms.txt y la página de inicio,
 *   - las herramientas MCP,
 *   - el endpoint /v1/demo/:tool.
 * Así el precio y la descripción nunca se desalinean entre canales.
 */

export type McpGroup = "dev" | "web";

export interface ToolContext {
  env: Env;
  /** Para tareas en segundo plano (p. ej. guardar en caché sin bloquear la respuesta). */
  waitUntil: (promise: Promise<unknown>) => void;
}

export interface ToolDef<I extends z.ZodObject = z.ZodObject, O extends z.ZodType = z.ZodType> {
  /** Identificador estable: se usa en la ruta /v1/<slug> y como nombre de la herramienta MCP. */
  slug: string;
  /** Nombre de la herramienta en MCP (snake_case, en inglés). */
  mcpName: string;
  /** Título legible. */
  title: string;
  /** Descripción en inglés para agentes: qué hace, cuándo usarla, qué devuelve. Máximo 2 frases. */
  description: string;
  /** Precio por llamada en USD. */
  priceUsd: number;
  /** Servidor MCP al que pertenece. */
  mcpGroup: McpGroup;
  tags: string[];
  input: I;
  output: O;
  /** Entrada y salida de ejemplo: alimentan la demo, OpenAPI, Bazaar y las pruebas. */
  example: { input: z.input<I>; output: z.output<O> };
  /** Lógica de la herramienta. Recibe la entrada ya validada. */
  run: (input: z.output<I>, ctx: ToolContext) => Promise<z.input<O>>;
}

export function defineTool<I extends z.ZodObject, O extends z.ZodType>(def: ToolDef<I, O>): ToolDef<I, O> {
  return def;
}

/** Precio con formato que acepta el middleware x402 ("$0.0005"). */
export function priceString(priceUsd: number): string {
  return `$${priceUsd.toString()}`;
}

/** Entrada que pasa el esquema pero la lógica rechaza (p. ej. una expresión cron inválida): responde 400. */
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

/** Herramienta aún no implementada: responde 501 con un mensaje claro. */
export class NotImplementedError extends Error {
  constructor(slug: string) {
    super(`Tool "${slug}" is not implemented yet.`);
    this.name = "NotImplementedError";
  }
}
