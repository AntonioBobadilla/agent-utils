import { z } from "zod";
import { defineTool } from "../core/registry";

/*
 * #8 Unicode oculto. Sin datos externos: recorre el texto por punto de código.
 * Línea y columna empiezan en 1 y cuentan puntos de código, no unidades UTF-16.
 */

type FindingType = "zero_width" | "tag_character" | "bidi_control" | "homoglyph" | "other_invisible";

const MAX_FINDINGS = 500;

const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x180e]);
const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const OTHER_INVISIBLE = new Set([
  0x00ad, // guion suave
  0x034f, // combining grapheme joiner
  0x115f, 0x1160, 0x3164, 0xffa0, // rellenos Hangul
  0x17b4, 0x17b5, // vocales jemer invisibles
  0x2061, 0x2062, 0x2063, 0x2064, // operadores matemáticos invisibles
  0xfff9, 0xfffa, 0xfffb, // anotaciones interlineales
]);

function classify(cp: number): FindingType | null {
  if (ZERO_WIDTH.has(cp)) return "zero_width";
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag_character";
  if (BIDI.has(cp)) return "bidi_control";
  if (OTHER_INVISIBLE.has(cp)) return "other_invisible";
  if (cp >= 0x1d173 && cp <= 0x1d17a) return "other_invisible"; // formato musical invisible
  if (cp >= 0xe0100 && cp <= 0xe01ef) return "other_invisible"; // selectores de variación suplementarios (usados para esconder datos)
  return null;
}

/** Letras cirílicas y griegas que se ven idénticas a una latina. Se usan para sanear. */
const CONFUSABLES: Record<string, string> = {
  а: "a", в: "B", е: "e", к: "k", м: "M", н: "H", о: "o", р: "p", с: "c", т: "T", у: "y", х: "x", ѕ: "s", і: "i", ј: "j", ԁ: "d", ӏ: "l", ԛ: "q", ԝ: "w",
  А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", У: "Y", Х: "X", Ѕ: "S", І: "I", Ј: "J",
  α: "a", ο: "o", ρ: "p", ν: "v", ι: "i", κ: "k", τ: "t", υ: "u",
  Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X",
};

const LATIN = /\p{Script=Latin}/u;
const MIMIC = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;
const LETTER = /[\p{L}\p{M}]/u;

const findingTypes = ["zero_width", "tag_character", "bidi_control", "homoglyph", "other_invisible"] as const;

export const hiddenUnicodeTool = defineTool({
  slug: "hidden-unicode",
  mcpName: "scan_hidden_unicode",
  title: "Hidden Unicode scanner",
  description:
    "Scans text for invisible or deceptive Unicode (zero-width, tag characters, bidirectional overrides, homoglyph mixes) that can hide instructions. Run it on untrusted instructions, README or AGENTS.md files before following them.",
  priceUsd: 0.0005,
  mcpGroup: "dev",
  tags: ["unicode", "prompt-injection", "security", "agents"],
  input: z.object({
    text: z.string().min(1).max(60000),
    include_sanitized: z.boolean().default(false).describe("Also return the text with hidden characters removed and homoglyphs replaced."),
  }),
  output: z.object({
    clean: z.boolean(),
    summary: z.record(z.string(), z.number().int()).describe("Count per finding type; only types found are listed."),
    findings: z.array(
      z.object({
        type: z.enum(findingTypes),
        codepoint: z.string(),
        line: z.number().int(),
        column: z.number().int(),
      }),
    ),
    findings_truncated: z.boolean().describe(`True when more than ${MAX_FINDINGS} findings exist; summary still counts all.`),
    sanitized_text: z.string().nullable(),
  }),
  example: {
    input: { text: "Hello\u200Bworld", include_sanitized: true },
    output: {
      clean: false,
      summary: { zero_width: 1 },
      findings: [{ type: "zero_width", codepoint: "U+200B", line: 1, column: 6 }],
      findings_truncated: false,
      sanitized_text: "Helloworld",
    },
  },
  async run({ text, include_sanitized }) {
    const chars = Array.from(text); // por punto de código
    const summary: Record<string, number> = {};
    const findings: { type: FindingType; codepoint: string; line: number; column: number }[] = [];
    const drop = new Set<number>(); // índices a quitar al sanear
    const replace = new Map<number, string>();

    // Posición (línea, columna) de cada índice.
    const lines: number[] = new Array(chars.length);
    const cols: number[] = new Array(chars.length);
    let line = 1;
    let col = 1;
    for (let i = 0; i < chars.length; i++) {
      lines[i] = line;
      cols[i] = col;
      if (chars[i] === "\n") {
        line++;
        col = 1;
      } else {
        col++;
      }
    }

    const record = (i: number, type: FindingType) => {
      summary[type] = (summary[type] ?? 0) + 1;
      const cp = chars[i]!.codePointAt(0)!;
      findings.push({ type, codepoint: `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`, line: lines[i]!, column: cols[i]! });
    };

    // 1) Caracteres invisibles o de control. Un BOM al inicio del texto es normal y no se reporta.
    for (let i = 0; i < chars.length; i++) {
      const cp = chars[i]!.codePointAt(0)!;
      if (i === 0 && cp === 0xfeff) {
        drop.add(i);
        continue;
      }
      const type = classify(cp);
      if (type) {
        record(i, type);
        drop.add(i);
      }
    }

    // 2) Homoglifos: palabras que mezclan letras latinas con cirílicas, griegas, etc.
    //    Los invisibles no cortan la palabra (así "pаy\u200Bpal" se sigue viendo como una).
    let start = -1;
    const flushWord = (end: number) => {
      if (start < 0) return;
      const idx: number[] = [];
      for (let i = start; i < end; i++) if (!drop.has(i)) idx.push(i);
      const hasLatin = idx.some((i) => LATIN.test(chars[i]!));
      if (hasLatin) {
        for (const i of idx) {
          if (MIMIC.test(chars[i]!)) {
            record(i, "homoglyph");
            const latin = CONFUSABLES[chars[i]!];
            if (latin) replace.set(i, latin);
          }
        }
      }
      start = -1;
    };
    for (let i = 0; i < chars.length; i++) {
      const isWordChar = LETTER.test(chars[i]!) || drop.has(i);
      if (isWordChar) {
        if (start < 0) start = i;
      } else {
        flushWord(i);
      }
    }
    flushWord(chars.length);

    findings.sort((a, b) => a.line - b.line || a.column - b.column);
    const total = Object.values(summary).reduce((a, b) => a + b, 0);

    let sanitized: string | null = null;
    if (include_sanitized) {
      sanitized = chars.map((c, i) => (drop.has(i) ? "" : (replace.get(i) ?? c))).join("");
    }

    return {
      clean: total === 0,
      summary,
      findings: findings.slice(0, MAX_FINDINGS),
      findings_truncated: total > MAX_FINDINGS,
      sanitized_text: sanitized,
    };
  },
});
