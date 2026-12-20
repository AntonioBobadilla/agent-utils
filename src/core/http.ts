import type { HonoRequest } from "hono";
import { z } from "zod";
import { NotImplementedError, ToolInputError, type ToolDef } from "./registry";
import type { Env } from "../env";

/** Formato único de error para todas las rutas. */
export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

export function errorBody(code: string, message: string, details?: unknown): ApiError {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

/**
 * Lee el body respetando el tamaño máximo ANTES de parsear o ejecutar lógica.
 * Rechaza por Content-Length si viene, y también si el body real excede el límite.
 */
export async function readJsonBody(
  req: HonoRequest,
  maxBytes: string | undefined,
): Promise<{ ok: true; value: unknown } | { ok: false; status: 400 | 413 | 415; body: ApiError }> {
  const max = Number(maxBytes || "65536");
  const type = req.header("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) {
    return { ok: false, status: 415, body: errorBody("unsupported_media_type", "Send Content-Type: application/json.") };
  }
  const declared = Number(req.header("content-length") ?? "0");
  if (declared > max) {
    return { ok: false, status: 413, body: errorBody("payload_too_large", `Body exceeds ${max} bytes.`) };
  }
  const buf = await req.arrayBuffer();
  if (buf.byteLength > max) {
    return { ok: false, status: 413, body: errorBody("payload_too_large", `Body exceeds ${max} bytes.`) };
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(buf)) };
  } catch {
    return { ok: false, status: 400, body: errorBody("invalid_json", "Body is not valid JSON.") };
  }
}

/** Ejecuta una herramienta: valida entrada, corre la lógica y valida la salida. */
export async function runTool(
  tool: ToolDef,
  raw: unknown,
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<{ status: 200 | 400 | 500 | 501; body: unknown }> {
  const parsed = tool.input.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: errorBody("invalid_input", "Input does not match the schema.", z.treeifyError(parsed.error)) };
  }
  try {
    const result = await tool.run(parsed.data, { env, waitUntil });
    const checked = tool.output.safeParse(result);
    if (!checked.success) {
      // Nunca devolvemos una respuesta malformada: si la salida no cumple el esquema, es un error nuestro.
      console.error(`[${tool.slug}] output failed schema`, z.treeifyError(checked.error));
      return { status: 500, body: errorBody("internal_error", "The tool produced an invalid response.") };
    }
    return { status: 200, body: checked.data };
  } catch (err) {
    if (err instanceof ToolInputError) {
      return { status: 400, body: errorBody("invalid_input", err.message) };
    }
    if (err instanceof NotImplementedError) {
      return { status: 501, body: errorBody("not_implemented", err.message) };
    }
    console.error(`[${tool.slug}] failed`, err);
    return { status: 500, body: errorBody("internal_error", "The tool failed to run.") };
  }
}
