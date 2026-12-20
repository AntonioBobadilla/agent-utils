import { z } from "zod";
import { defineTool } from "../core/registry";
import { type Finding, lintOutput, lintResult, snippet } from "./shared";

/*
 * #10 Linter de RLS para Postgres y Supabase. Análisis estático por sentencia, sin conectarse a
 * ninguna base. Solo revisa el esquema public (el que Supabase expone por su API) y lo que está en
 * el SQL recibido: si RLS se activa en otro archivo de migración, aquí se verá como faltante.
 *
 *   RLS_TABLE_NOT_ENABLED          critical  tabla en public sin ENABLE ROW LEVEL SECURITY en el archivo
 *   RLS_DISABLED                   critical  DISABLE ROW LEVEL SECURITY
 *   RLS_POLICY_ALWAYS_TRUE         high      política de escritura con USING (true) / WITH CHECK (true)
 *                                  medium    política de lectura con USING (true)
 *   RLS_POLICY_USER_METADATA       high      política que confía en user_metadata (lo edita el propio usuario)
 *   RLS_GRANT_WRITE_TO_ANON        high      GRANT INSERT/UPDATE/DELETE/ALL … TO anon o public
 *   RLS_SECURITY_DEFINER_SEARCH_PATH high    función SECURITY DEFINER sin SET search_path
 *   RLS_VIEW_BYPASSES_RLS          medium    vista en public sin security_invoker (o vista materializada)
 */

interface Statement {
  text: string; // con comentarios quitados y cuerpos $$…$$ vaciados
  original: string;
  line: number; // línea donde empieza
}

/** Separa el SQL en sentencias, respetando cadenas, identificadores entre comillas, comentarios y $$. */
export function splitStatements(sql: string): Statement[] {
  const out: Statement[] = [];
  let text = "";
  let original = "";
  let line = 1;
  let startLine = -1;
  let i = 0;
  const DOLLAR = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;
  const push = () => {
    if (text.trim()) out.push({ text: text.trim(), original: original.trim(), line: startLine });
    text = "";
    original = "";
    startLine = -1;
  };
  /** Agrega un trozo: `keep` va al texto que se analiza, `chunk` al original que se muestra. */
  const take = (chunk: string, keep: string, isCode: boolean) => {
    if (startLine < 0 && isCode) startLine = line;
    if (startLine >= 0) {
      text += keep;
      original += chunk;
    }
    for (const ch of chunk) if (ch === "\n") line++;
  };
  /** Fin (exclusivo) de lo que empieza en i y termina en `close`, o el final del texto. */
  const until = (close: string, from: number) => {
    const end = sql.indexOf(close, from);
    return end < 0 ? sql.length : end + close.length;
  };

  while (i < sql.length) {
    const c = sql[i]!;
    let end: number;
    if (c === ";") {
      original += ";";
      push();
      i++;
      continue;
    }
    if (sql.startsWith("--", i)) {
      end = sql.indexOf("\n", i);
      if (end < 0) end = sql.length;
      take(sql.slice(i, end), " ", false);
    } else if (sql.startsWith("/*", i)) {
      end = until("*/", i + 2);
      const chunk = sql.slice(i, end);
      take(chunk, chunk.replace(/[^\n]/g, "") || " ", false);
    } else if (c === "'" || c === '"') {
      end = i + 1;
      while (end < sql.length && !(sql[end] === c && sql[end + 1] !== c)) end += sql[end] === c ? 2 : 1;
      end = Math.min(end + 1, sql.length);
      const chunk = sql.slice(i, end);
      take(chunk, chunk, true);
    } else if ((DOLLAR.lastIndex = i) >= 0 && DOLLAR.test(sql)) {
      const tag = sql.slice(i, DOLLAR.lastIndex);
      end = until(tag, DOLLAR.lastIndex);
      take(sql.slice(i, end), `${tag} ${tag}`, true); // el cuerpo de la función no se analiza
    } else {
      end = i + 1;
      take(c, c, /\S/.test(c));
    }
    i = end;
  }
  push();
  return out;
}

/** "public.notes", "\"Notes\"", notes → notes; otro esquema → null (no se expone por la API). */
function publicName(raw: string): string | null {
  const parts = raw.split(".").map((p) => p.replace(/^"|"$/g, ""));
  if (parts.length === 1) return parts[0]!.toLowerCase();
  return parts[0]!.toLowerCase() === "public" ? parts[1]!.toLowerCase() : null;
}

const NAME = `((?:"[^"]+"|[\\w$]+)(?:\\.(?:"[^"]+"|[\\w$]+))?)`;
const RE = {
  createTable: new RegExp(`^create\\s+(?:(?:global|local)\\s+)?(?:(temp|temporary|unlogged)\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}`, "i"),
  alterTable: new RegExp(`^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${NAME}`, "i"),
  createPolicy: new RegExp(`^create\\s+policy\\s+(?:"[^"]+"|[\\w$]+)\\s+on\\s+${NAME}`, "i"),
  grant: /^grant\s+(.+?)\s+on\s+(?!schema\b|function\b|functions\b|sequence\b|sequences\b|all\s+(?:functions|sequences|routines)\b)(.+?)\s+to\s+(.+?)(?:\s+with\s+grant\s+option)?$/is,
  createFunction: new RegExp(`^create\\s+(?:or\\s+replace\\s+)?(function|procedure)\\s+${NAME}`, "i"),
  createView: new RegExp(`^create\\s+(?:or\\s+replace\\s+)?(?:(materialized)\\s+)?view\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}`, "i"),
  alterView: new RegExp(`^alter\\s+view\\s+(?:if\\s+exists\\s+)?${NAME}`, "i"),
};

export const rlsTool = defineTool({
  slug: "postgres-rls-lint",
  mcpName: "lint_postgres_rls",
  title: "Postgres / Supabase RLS lint",
  description:
    "Static lint for Postgres and Supabase SQL: flags tables without row level security, policies using true, grants to anon or public without auth checks, and SECURITY DEFINER functions without search_path.",
  priceUsd: 0.002,
  mcpGroup: "dev",
  tags: ["postgres", "supabase", "rls", "security", "lint"],
  input: z.object({ sql: z.string().min(1).max(60000).describe("A migration or schema file. Only the public schema is checked.") }),
  output: lintOutput,
  example: {
    input: { sql: "create table notes (id uuid primary key, user_id uuid, body text);" },
    output: {
      passed: false,
      risk_score: 40,
      summary: { critical: 1, high: 0, medium: 0, low: 0 },
      findings: [
        {
          rule_id: "RLS_TABLE_NOT_ENABLED",
          severity: "critical",
          line: 1,
          message: "Table 'notes' is created in the public schema without ENABLE ROW LEVEL SECURITY in this file.",
          snippet: "create table notes (id uuid primary key, user_id uuid, body text);",
          fix_suggestion: "Add: alter table notes enable row level security; then define policies using auth.uid().",
        },
      ],
    },
  },
  async run({ sql }) {
    const statements = splitStatements(sql);
    const findings: Finding[] = [];
    const add = (s: Statement, f: Omit<Finding, "line" | "snippet">) => findings.push({ ...f, line: s.line, snippet: snippet(s.original) });

    const tables = new Map<string, Statement>();
    const rlsEnabled = new Set<string>();
    const views = new Map<string, Statement>();
    const invokerViews = new Set<string>();

    for (const s of statements) {
      const t = s.text.replace(/\s+/g, " ");
      let m: RegExpExecArray | null;

      if ((m = RE.createTable.exec(t))) {
        const name = publicName(m[2]!);
        if (!m[1]?.match(/^temp/i) && name) tables.set(name, s);
      } else if ((m = RE.alterTable.exec(t))) {
        const name = publicName(m[1]!);
        if (name && /\benable\s+row\s+level\s+security\b/i.test(t)) rlsEnabled.add(name);
        if (name && /\bdisable\s+row\s+level\s+security\b/i.test(t)) {
          add(s, {
            rule_id: "RLS_DISABLED",
            severity: "critical",
            message: `Row level security is disabled on '${name}'; every row is readable and writable through the API with the anon key.`,
            fix_suggestion: `Keep RLS enabled (alter table ${name} enable row level security) and express access rules as policies.`,
          });
        }
      } else if ((m = RE.createPolicy.exec(t))) {
        const table = publicName(m[1]!) ?? m[1]!;
        if (/\bas\s+restrictive\b/i.test(t)) continue; // una política restrictiva con true no abre nada
        const command = (/\bfor\s+(all|select|insert|update|delete)\b/i.exec(t)?.[1] ?? "all").toLowerCase();
        const alwaysTrue = /\busing\s*\(\s*true\s*\)/i.test(t) || /\bwith\s+check\s*\(\s*true\s*\)/i.test(t);
        if (alwaysTrue) {
          const write = command !== "select";
          const roles = /\bto\s+(.+?)(?=\s+using\b|\s+with\s+check\b|$)/i.exec(t)?.[1]?.trim() ?? "public";
          add(s, {
            rule_id: "RLS_POLICY_ALWAYS_TRUE",
            severity: write ? "high" : "medium",
            message: `Policy on '${table}' for ${command.toUpperCase()} to ${roles} is always true: it lets those roles ${write ? "modify any row" : "read every row"}.`,
            fix_suggestion: "Restrict it to the row owner, e.g. using ((select auth.uid()) = user_id), and limit the roles with 'to authenticated'.",
          });
        }
        if (/user_metadata|raw_user_meta_data/i.test(t)) {
          add(s, {
            rule_id: "RLS_POLICY_USER_METADATA",
            severity: "high",
            message: `Policy on '${table}' trusts user_metadata, which every user can edit for themselves.`,
            fix_suggestion: "Use app_metadata (only the server can write it) or a roles table instead of user_metadata.",
          });
        }
      } else if ((m = RE.grant.exec(t))) {
        const privileges = m[1]!.toLowerCase();
        const grantees = m[3]!.toLowerCase().split(",").map((g) => g.trim().replace(/^"|"$/g, ""));
        const risky = grantees.filter((g) => g === "anon" || g === "public");
        if (risky.length && /\b(all|insert|update|delete|truncate)\b/.test(privileges)) {
          add(s, {
            rule_id: "RLS_GRANT_WRITE_TO_ANON",
            severity: "high",
            message: `Write privileges (${snippet(m[1]!, 60)}) are granted to ${risky.join(", ")} on ${snippet(m[2]!, 60)}; without strict policies anyone can change data.`,
            fix_suggestion: "Grant write privileges only to authenticated (or service_role) and keep RLS policies on every table.",
          });
        }
      } else if ((m = RE.createFunction.exec(t))) {
        if (/\bsecurity\s+definer\b/i.test(t) && !/\bset\s+search_path\b/i.test(t)) {
          add(s, {
            rule_id: "RLS_SECURITY_DEFINER_SEARCH_PATH",
            severity: "high",
            message: `SECURITY DEFINER ${m[1]!.toLowerCase()} '${m[2]}' does not set search_path; a caller can shadow objects it uses and run code with its owner's rights.`,
            fix_suggestion: "Add \"set search_path = ''\" and schema-qualify every object in the body (public.table, auth.uid()).",
          });
        }
      } else if ((m = RE.createView.exec(t))) {
        const name = publicName(m[2]!);
        if (!name) continue;
        if (m[1]) {
          add(s, {
            rule_id: "RLS_VIEW_BYPASSES_RLS",
            severity: "medium",
            message: `Materialized view '${name}' in the public schema has no RLS; its rows are exposed through the API.`,
            fix_suggestion: "Move it to a non-exposed schema, or revoke select from anon and authenticated.",
          });
        } else {
          views.set(name, s);
          if (/security_invoker\s*=\s*(true|on|1|yes)\b/i.test(t)) invokerViews.add(name);
        }
      } else if ((m = RE.alterView.exec(t))) {
        const name = publicName(m[1]!);
        if (name && /security_invoker\s*=\s*(true|on|1|yes)\b/i.test(t)) invokerViews.add(name);
      }
    }

    for (const [name, s] of tables) {
      if (rlsEnabled.has(name)) continue;
      add(s, {
        rule_id: "RLS_TABLE_NOT_ENABLED",
        severity: "critical",
        message: `Table '${name}' is created in the public schema without ENABLE ROW LEVEL SECURITY in this file.`,
        fix_suggestion: `Add: alter table ${name} enable row level security; then define policies using auth.uid().`,
      });
    }
    for (const [name, s] of views) {
      if (invokerViews.has(name)) continue;
      add(s, {
        rule_id: "RLS_VIEW_BYPASSES_RLS",
        severity: "medium",
        message: `View '${name}' runs with its owner's rights, so it ignores the RLS policies of the tables it reads.`,
        fix_suggestion: `Create it with (security_invoker = true), or: alter view ${name} set (security_invoker = true);`,
      });
    }

    return lintResult(findings);
  },
});
