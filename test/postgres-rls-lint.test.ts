import { describe, expect, it } from "vitest";
import { runTool } from "../src/core/http";
import type { Env } from "../src/env";
import { rlsTool, splitStatements } from "../src/tools/postgres-rls-lint";

const env = {} as Env;
const noop = () => {};

type Out = { passed: boolean; risk_score: number; summary: Record<string, number>; findings: { rule_id: string; severity: string; line: number | null; snippet: string | null }[] };
const lint = async (sql: string) => {
  const res = await runTool(rlsTool, { sql }, env, noop);
  expect(res.status).toBe(200);
  return res.body as Out;
};
const rules = (o: Out) => o.findings.map((f) => `${f.rule_id}@${f.line}`);

describe("#10 linter de RLS", () => {
  it("coincide con el ejemplo del registro", async () => {
    const res = await runTool(rlsTool, rlsTool.example.input, env, noop);
    expect(res.body).toEqual(rlsTool.example.output);
  });

  it("una migración correcta de Supabase pasa", async () => {
    const out = await lint(`
-- Notas por usuario
create table public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id),
  body text
);
alter table public.notes enable row level security;

create policy "owner can read" on public.notes for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "owner can write" on notes for insert to authenticated
  with check ((select auth.uid()) = user_id);

create table private.audit (id bigint);
create temp table scratch (x int);

create function public.is_admin() returns boolean
language sql security definer set search_path = ''
as $$ select coalesce((auth.jwt() -> 'app_metadata' ->> 'admin')::boolean, false); $$;

create view public.my_notes with (security_invoker = true) as select * from public.notes;
grant select on public.notes to anon;
`);
    expect(out.findings).toEqual([]);
    expect(out.passed).toBe(true);
  });

  it("detecta políticas abiertas, user_metadata, grants y funciones sin search_path, con su línea", async () => {
    const out = await lint(`create table posts (id int, author uuid);
alter table posts enable row level security;
create policy "anyone reads" on posts for select using (true);
create policy "anyone writes" on posts for all to anon using (true) with check (true);
create policy "admins" on posts for delete
  using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');
grant insert, update on posts to anon;
create or replace function public.promote(uid uuid) returns void
language plpgsql security definer
as $fn$
begin
  -- ; punto y coma dentro del cuerpo: no corta la sentencia
  update posts set author = uid;
end;
$fn$;
alter table posts disable row level security;
create view public.all_posts as select * from posts;
`);
    expect(rules(out)).toEqual([
      "RLS_DISABLED@16",
      "RLS_POLICY_ALWAYS_TRUE@4",
      "RLS_POLICY_USER_METADATA@5",
      "RLS_GRANT_WRITE_TO_ANON@7",
      "RLS_SECURITY_DEFINER_SEARCH_PATH@8",
      "RLS_POLICY_ALWAYS_TRUE@3",
      "RLS_VIEW_BYPASSES_RLS@17",
    ]);
    expect(out.risk_score).toBe(100);
    expect(out.findings.find((f) => f.line === 8)!.snippet).toMatch(/^create or replace function public\.promote/);
  });

  it("no se deja engañar por comentarios ni cadenas", async () => {
    const out = await lint(`/* create table ghost (id int); */
-- create table ghost2 (id int);
create table public.t (note text default 'alter table t enable row level security; using (true)');
`);
    expect(rules(out)).toEqual(["RLS_TABLE_NOT_ENABLED@3"]);
  });

  it("una política restrictiva con true no se reporta", async () => {
    const out = await lint(`create policy p on public.x as restrictive for all using (true);`);
    expect(out.findings).toEqual([]);
  });
});

describe("splitStatements", () => {
  it("corta por punto y coma fuera de cadenas, comentarios y $$, y guarda la línea de inicio", () => {
    const parts = splitStatements(`select 1;\n\n-- nota\nselect 'a;b';\ncreate function f() returns int as $$ select 1; $$ language sql;\nselect "x;y"`);
    expect(parts.map((p) => [p.line, p.text])).toEqual([
      [1, "select 1"],
      [4, "select 'a;b'"],
      [5, "create function f() returns int as $$ $$ language sql"],
      [6, 'select "x;y"'],
    ]);
  });
});
