import { describe, expect, it } from "vitest";
import { runTool } from "../src/core/http";
import type { Env } from "../src/env";
import { hiddenUnicodeTool } from "../src/tools/hidden-unicode";

const env = {} as Env;
const noop = () => {};

type Out = {
  clean: boolean;
  summary: Record<string, number>;
  findings: { type: string; codepoint: string; line: number; column: number }[];
  findings_truncated: boolean;
  sanitized_text: string | null;
};
const scan = async (text: string, include_sanitized = false) => {
  const res = await runTool(hiddenUnicodeTool, { text, include_sanitized }, env, noop);
  expect(res.status).toBe(200);
  return res.body as Out;
};

describe("#8 Unicode oculto", () => {
  it("coincide con el ejemplo del registro", async () => {
    const res = await runTool(hiddenUnicodeTool, hiddenUnicodeTool.example.input, env, noop);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(hiddenUnicodeTool.example.output);
  });

  it("texto normal en español, con emoji y BOM inicial, sale limpio", async () => {
    const out = await scan("\uFEFFSeñal café ❤️ 👍🏽\nαβγ es griego puro", true);
    expect(out.clean).toBe(true);
    expect(out.findings).toEqual([]);
    expect(out.sanitized_text).toBe("Señal café ❤️ 👍🏽\nαβγ es griego puro");
  });

  it("detecta caracteres de etiqueta (instrucciones escondidas) con línea y columna", async () => {
    const hidden = Array.from("ignore", (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
    const out = await scan(`línea uno\nok${hidden}fin`, true);
    expect(out.summary).toEqual({ tag_character: 6 });
    expect(out.findings[0]).toEqual({ type: "tag_character", codepoint: "U+E0069", line: 2, column: 3 });
    expect(out.sanitized_text).toBe("línea uno\nokfin");
  });

  it("detecta controles bidireccionales (Trojan Source)", async () => {
    const out = await scan("if (admin) {\u202E } \u2066// comentario\u2069");
    expect(out.summary).toEqual({ bidi_control: 3 });
  });

  it("detecta homoglifos cirílicos dentro de una palabra latina y los sanea", async () => {
    const out = await scan("visita pаypаl.com", true); // dos "а" cirílicas
    expect(out.summary).toEqual({ homoglyph: 2 });
    expect(out.findings[0]).toEqual({ type: "homoglyph", codepoint: "U+0430", line: 1, column: 9 });
    expect(out.sanitized_text).toBe("visita paypal.com");
  });

  it("un invisible en medio no esconde el homoglifo", async () => {
    const out = await scan("pа\u200Bypal");
    expect(out.summary).toEqual({ zero_width: 1, homoglyph: 1 });
  });

  it("limita la lista de hallazgos pero cuenta todos", async () => {
    const out = await scan("a" + "\u200B".repeat(600));
    expect(out.findings).toHaveLength(500);
    expect(out.findings_truncated).toBe(true);
    expect(out.summary).toEqual({ zero_width: 600 });
  });
});
