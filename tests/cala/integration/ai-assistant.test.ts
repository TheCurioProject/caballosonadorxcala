import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// The AI assistant in the database: one daily limit per person, strikes and
// blocks, the owner's "Salud de IA" (Ajustes → Sistema) and what nobody else
// may touch. Ported from the standalone CALA without plans or a team panel.
let db: PGlite;
const u = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ana = u(4), luis = u(5), outsider = u(6), desk = u(7), admin = u(8);
const brisa = u(11), luna = u(12);
/* eslint-disable @typescript-eslint/no-explicit-any */
async function as<T>(user: string | null, work: () => Promise<T>) {
  await db.exec(`reset role;select set_config('request.jwt.claim.sub','${user ?? ""}',false);${user ? "set role authenticated;" : ""}`);
  try {
    return await work();
  } finally {
    await db.exec("reset role;select set_config('request.jwt.claim.sub','',false);");
  }
}
const call = async (name: string, ...args: unknown[]) =>
  (await db.query<{ r: any }>(`select public.${name}(${args.map((_, i) => `$${i + 1}`).join(",")}) r`, args.map((a) => (a !== null && typeof a === "object" ? JSON.stringify(a) : a)))).rows[0].r;
const service = async <T = any>(name: string, ...args: unknown[]): Promise<T> => {
  await db.exec("set role service_role");
  try {
    return await call(name, ...args);
  } finally {
    await db.exec("reset role");
  }
};
/** Salud de IA, as a person of workspace `org`. */
const health = (user: string, org: string, command: object) => as(user, () => call("cala_ai_health", org, command));
const one = async (sql: string) => Object.values((await db.query<Record<string, unknown>>(sql)).rows[0] ?? {})[0];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;grant usage on schema public to service_role;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  for (const [id, name] of [[ana, "Ana López"], [luis, "Luis Pérez"], [outsider, "Nadie"], [desk, "Dani Recepción"], [admin, "Alma Admin"]])
    await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)", [id, `${name.split(" ")[0].toLowerCase()}@x.mx`, JSON.stringify({ name })]);
  const role = (key: string) => `(select id from public.roles where key='${key}' and organization_id is null)`;
  await db.exec(`
   insert into public.organizations(id,name) values('${brisa}','Casa Brisa'),('${luna}','Hotel Luna');
   insert into public.organization_members(organization_id,user_id,role_id) values
    ('${brisa}','${ana}',${role("owner")}),('${brisa}','${desk}',${role("front_desk")}),('${brisa}','${admin}',${role("admin")}),
    ('${luna}','${luis}',${role("manager")});
  `);
}, 90000);
afterAll(async () => {
  await db?.close();
});

test("nobody but the server reaches the assistant's functions and tables", async () => {
  for (const fn of [`pms_service_ai_begin('${ana}','${brisa}')`, "pms_service_ai_settings()", "pms_service_ai_maintenance()", `pms_service_ai_finish(1,'{}')`, `pms_service_ai_alert('x','t','b')`])
    await expect(as(ana, () => db.query(`select public.${fn}`)), fn).rejects.toThrow(/permission denied/);
  for (const table of ["ai_settings", "ai_events", "ai_blocks", "throttle"]) {
    await expect(as(ana, () => db.query(`select * from pms_private.${table}`))).rejects.toThrow(/permission denied/);
  }
  // Salud de IA is for the owner and administrators of that workspace.
  await expect(health(desk, brisa, { type: "read" })).rejects.toThrow(/FORBIDDEN/);
  await expect(health(outsider, brisa, { type: "read" })).rejects.toThrow(/FORBIDDEN/);
  await expect(health(luis, luna, { type: "read" })).rejects.toThrow(/FORBIDDEN/);
  await expect(health(ana, luna, { type: "read" })).rejects.toThrow(/FORBIDDEN/);
  expect((await health(admin, brisa, { type: "read" })).settings).toMatchObject({ enabled: true, dailyLimit: 40 });
});

test("only members of the workspace ask, and they learn their own account, nothing else", async () => {
  await expect(service("pms_service_ai_begin", outsider, brisa)).rejects.toThrow(/FORBIDDEN/);
  await expect(service("pms_service_ai_begin", luis, brisa)).rejects.toThrow(/FORBIDDEN/);
  const begin = await service("pms_service_ai_begin", luis, luna);
  expect(begin).toMatchObject({ ok: true, mode: "normal", limit: 40, used: 1, account: { name: "Luis", role: "manager", workspace: "Hotel Luna", properties: 0 } });
  expect(begin.account).not.toHaveProperty("plan");
  await service("pms_service_ai_finish", begin.id, { kind: "answer", model: "@cf/google/gemma-4-26b-a4b-it", neurons: 120, ms: 900, topic: "calendario" });
  // Once finished it cannot be rewritten.
  await expect(service("pms_service_ai_finish", begin.id, { kind: "answer", neurons: 1 })).rejects.toThrow(/NOT_FOUND/);
  await expect(service("pms_service_ai_finish", begin.id, { kind: "pending" })).rejects.toThrow(/VALIDATION/);
});

test("one daily limit per person, and the owner changes it", async () => {
  expect(await service("pms_service_ai_status", ana, brisa)).toMatchObject({ enabled: true, limit: 40, used: 0, guide: false });
  await health(ana, brisa, { type: "save", dailyLimit: 2 });
  for (let i = 0; i < 2; i++) {
    const b = await service("pms_service_ai_begin", ana, brisa);
    expect(b.ok).toBe(true);
    await service("pms_service_ai_finish", b.id, { kind: "guide" });
  }
  expect(await service("pms_service_ai_begin", ana, brisa)).toMatchObject({ ok: false, reason: "limit", limit: 2, used: 2 });
  await health(ana, brisa, { type: "save", dailyLimit: 40 });
  expect((await service("pms_service_ai_begin", ana, brisa)).ok).toBe(true);
  await expect(health(desk, brisa, { type: "save", dailyLimit: 1 })).rejects.toThrow(/FORBIDDEN/);
  expect(await one("select count(*) from public.audit_logs where action='ai.settings'")).toBe(2);
});

test("tricks add strikes, the third blocks the assistant for a day and the owner lifts it", async () => {
  const strike = async () => {
    const b = await service("pms_service_ai_begin", desk, brisa);
    return service("pms_service_ai_finish", b.id, { kind: "flag_input", reason: "override", strike: true });
  };
  expect(await strike()).toMatchObject({ strikes: 1, blocked: false, max: 3 });
  expect(await strike()).toMatchObject({ strikes: 2, blocked: false });
  const third = await strike();
  expect(third.blocked).toBe(true);
  const hours = (Date.parse(third.until) - Date.now()) / 3600e3;
  expect(hours).toBeGreaterThan(23);
  expect(hours).toBeLessThan(25);
  expect(await service("pms_service_ai_begin", desk, brisa)).toMatchObject({ ok: false, reason: "blocked" });
  expect((await service("pms_service_ai_status", desk, brisa)).until).toBeTruthy();
  const read = await health(ana, brisa, { type: "read" });
  expect(read.blocks).toEqual([expect.objectContaining({ name: "Dani Recepción", active: true, times: 1, reason: "override" })]);
  expect(read.today.flags).toBe(3);
  expect(read.today.blocked).toBe(1);
  // Another workspace's owner can't lift it.
  await expect(health(luis, luna, { type: "unblock", id: desk })).rejects.toThrow(/FORBIDDEN/);
  await health(ana, brisa, { type: "unblock", id: desk });
  expect((await service("pms_service_ai_begin", desk, brisa)).ok).toBe(true);
  // Blocked again later: days, not hours.
  await db.exec("update pms_private.ai_events set kind='error' where kind='pending'");
  await strike();
  await strike();
  const again = await strike();
  expect((Date.parse(again.until) - Date.now()) / 86400e3).toBeGreaterThan(6.9);
});

test("the day's budget turns answers shorter, then hands them to the guide", async () => {
  await health(ana, brisa, { type: "save", dailyBudget: 1000, saveAt: 50 });
  await db.exec("update pms_private.ai_events set neurons = 0");
  await db.exec(`insert into pms_private.ai_events(kind,neurons) values('answer',600)`);
  expect((await service("pms_service_ai_begin", ana, brisa)).mode).toBe("save");
  await db.exec(`insert into pms_private.ai_events(kind,neurons) values('answer',500)`);
  expect((await service("pms_service_ai_begin", ana, brisa)).mode).toBe("guide");
  expect((await service("pms_service_ai_status", ana, brisa)).guide).toBe(true);
  await health(ana, brisa, { type: "save", enabled: false, dailyBudget: 55000 });
  expect((await service("pms_service_ai_begin", ana, brisa)).mode).toBe("guide");
  await health(ana, brisa, { type: "save", enabled: true });
  expect((await service("pms_service_ai_begin", ana, brisa)).mode).toBe("normal");
});

test("feedback once per answer and only by who asked", async () => {
  const b = await service("pms_service_ai_begin", ana, brisa);
  await service("pms_service_ai_finish", b.id, { kind: "answer", neurons: 50 });
  await expect(service("pms_service_ai_feedback", luis, b.id, true)).rejects.toThrow(/NOT_FOUND/);
  await service("pms_service_ai_feedback", ana, b.id, true);
  await service("pms_service_ai_feedback", ana, b.id, false);
  expect(await one(`select count(*) from pms_private.ai_events where kind in ('feedback_up','feedback_down') and reason='${b.id}'`)).toBe(1);
});

test("upkeep forgets old traces, ends half-way questions, reports and alerts the owners", async () => {
  await db.exec(`insert into pms_private.ai_events(user_id,kind,at) values('${ana}','answer',now()-interval '31 days')`);
  await db.exec(`insert into pms_private.ai_events(user_id,kind,at) values('${ana}','pending',now()-interval '20 minutes')`);
  const report = await service("pms_service_ai_maintenance");
  expect(report).toMatchObject({ enabled: true });
  expect(await one("select count(*) from pms_private.ai_events where at < now()-interval '30 days'")).toBe(0);
  expect(await one("select count(*) from pms_private.ai_events where kind='pending' and at < now()-interval '10 minutes'")).toBe(0);
  await service("pms_service_ai_log", { feature: "check", ok: true, ms: 420, model: "@cf/google/gemma-4-26b-a4b-it", neurons: 3 });
  const read = await health(ana, brisa, { type: "read" });
  expect(read.check).toMatchObject({ ok: true, ms: 420 });
  expect(read.series).toHaveLength(30);
  expect(read.people[0]).toMatchObject({ name: expect.any(String), questions: expect.any(Number) });
  // Only this workspace's people.
  expect(read.people.some((p: any) => p.name === "Luis Pérez")).toBe(false);
  const security = await health(ana, brisa, { type: "events", group: "security" });
  expect(security.every((e: any) => ["flag_input", "flag_output", "blocked", "refused"].includes(e.kind))).toBe(true);
  expect(security.length).toBeGreaterThan(0);
  // An alert reaches owners and administrators as a notification, once an hour per kind.
  expect(await service("pms_service_ai_alert", "check", "El asistente de IA no responde", "Detalle")).toBe(2);
  expect(await service("pms_service_ai_alert", "check", "El asistente de IA no responde", "Detalle")).toBe(0);
  expect(await one(`select count(*) from public.notifications where kind='ai.health' and user_id='${desk}'`)).toBe(0);
});

test("the throttle counts atomically and tells how long to wait", async () => {
  const rule = [{ key: "a".repeat(32), max: 2, seconds: 60 }];
  expect(await service("pms_service_throttle", rule)).toBe(0);
  expect(await service("pms_service_throttle", rule)).toBe(0);
  expect(await service("pms_service_throttle", rule)).toBeGreaterThan(0);
});

// The consultant's knowledge: practices written by CALA, what it learns from public pages, and the owner's say.
const hash = (n: number) => n.toString(16).padStart(64, "0");
/** A Postgres array, as the server's client sends one. */
const arr = (list: string[]) => `{${list.join(",")}}`;
const learn = (user: string, org: string, command: object) => as(user, () => call("cala_ai_learn", org, command));

test("only the server learns and reads the practices; the team never reaches them", async () => {
  for (const fn of ["pms_service_ai_learn_next()", "pms_service_ai_playbook()", `pms_service_ai_learn_save('{}')`])
    await expect(as(ana, () => db.query(`select public.${fn}`)), fn).rejects.toThrow(/permission denied/);
  for (const table of ["ai_sources", "ai_playbook", "ai_learn_seen"])
    await expect(as(ana, () => db.query(`select * from pms_private.${table}`))).rejects.toThrow(/permission denied/);
  await expect(learn(desk, brisa, { type: "read" })).rejects.toThrow(/FORBIDDEN/);
  const tips = await service<{ titleEs: string; textEs: string }[]>("pms_service_ai_playbook");
  expect(tips.length).toBeGreaterThanOrEqual(15);
  // No paid plans in this CALA.
  expect(tips.some((t) => /plan pro/i.test(t.textEs))).toBe(false);
});

test("one page at a time, each once a week; an article is never paid for twice", async () => {
  const next = await service<{ id: number; url: string }>("pms_service_ai_learn_next");
  expect(next.url).toMatch(/^https:\/\//);
  expect(await service<string[]>("pms_service_ai_learn_unseen", arr([hash(1), hash(2)]))).toEqual([hash(1), hash(2)]);
  const tip = { hash: hash(1), topic: "marketing", niches: ["hotel", "Bad Niche"], score: 8, titleEs: "Fotos con luz", textEs: "Toma fotos con luz natural.", titleEn: "Photos in light", textEn: "Take photos in natural light." };
  expect(await service("pms_service_ai_learn_save", { source: next.id, ok: true, seen: [hash(1), hash(2)], tips: [tip], neurons: 30, ms: 900, model: "@cf/x/y" })).toBe(1);
  expect(await service<string[]>("pms_service_ai_learn_unseen", arr([hash(1), hash(2), hash(3)]))).toEqual([hash(3)]);
  expect(await one(`select niches::text from pms_private.ai_playbook where item_hash='${hash(1)}'`)).toBe("{hotel}");
  expect((await service<{ id: number }>("pms_service_ai_learn_next")).id).not.toBe(next.id);
  expect(Number(await one("select coalesce(sum(neurons),0) from pms_private.ai_events where feature='learn'"))).toBe(30);
});

test("the owner retires a practice, asks to review new ones, and manages sources", async () => {
  const learned = Number(await one(`select id from pms_private.ai_playbook where item_hash='${hash(1)}'`));
  await learn(ana, brisa, { type: "tip", id: learned, status: "retired" });
  const published = await service<{ id: number }[]>("pms_service_ai_playbook");
  expect(published.map((t) => t.id)).not.toContain(learned);
  await learn(admin, brisa, { type: "settings", review: true });
  const next = await service<{ id: number }>("pms_service_ai_learn_next");
  const tip = { hash: hash(4), topic: "precios", niches: [], score: 9, titleEs: "Precio de sábado", textEs: "Sube el sábado un poco.", titleEn: "Saturday price", textEn: "Raise Saturdays a little." };
  await service("pms_service_ai_learn_save", { source: next.id, ok: true, seen: [hash(4)], tips: [tip], neurons: 10 });
  expect(await one(`select status from pms_private.ai_playbook where item_hash='${hash(4)}'`)).toBe("pending");
  await expect(learn(ana, brisa, { type: "source", url: "http://inseguro.mx/feed", label: "x" })).rejects.toThrow();
  await learn(ana, brisa, { type: "source", url: "https://ejemplo.mx/feed/", label: "Ejemplo", lang: "es" });
  const read = await learn(ana, brisa, { type: "read" });
  expect(read.review).toBe(true);
  expect(read.counts.pending).toBe(1);
  expect(read.sources.some((s: { url: string }) => s.url === "https://ejemplo.mx/feed/")).toBe(true);
  await learn(ana, brisa, { type: "settings", enabled: false });
  expect(await service("pms_service_ai_learn_next")).toBeNull();
});
