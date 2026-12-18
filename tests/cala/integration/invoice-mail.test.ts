import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

/* eslint-disable @typescript-eslint/no-explicit-any */
let db: PGlite;
const ids = {
  org: "10000000-0000-0000-0000-000000000001",
  user: "20000000-0000-0000-0000-000000000001",
  house: "20000000-0000-0000-0000-000000000002",
  stranger: "20000000-0000-0000-0000-000000000003",
  prop: "30000000-0000-0000-0000-000000000001",
  type: "40000000-0000-0000-0000-000000000001",
  unit: "50000000-0000-0000-0000-000000000001",
  guest: "60000000-0000-0000-0000-000000000001",
  noMail: "60000000-0000-0000-0000-000000000002",
  plan: "80000000-0000-0000-0000-000000000001",
};
async function as(user: string | null) {
  await db.exec(
    user
      ? `reset role;select set_config('request.jwt.claim.sub','${user}',false);set role authenticated;`
      : `reset role;select set_config('request.jwt.claim.sub','',false);set role service_role;`,
  );
}
async function admin<T = any>(sql: string) {
  await db.exec("reset role");
  return (await db.query<T>(sql)).rows;
}
let key = 0;
const call = async (fn: string, c: Record<string, unknown>, ...more: string[]) =>
  (
    await db.query<{ r: any }>(`select public.${fn}($1::jsonb${more.length ? ",$2" : ""}) r`, [
      JSON.stringify({ organizationId: ids.org, propertyId: ids.prop, ...c }),
      ...more,
    ])
  ).rows[0].r;
const command = (c: Record<string, unknown>) => call("pms_command", c, `invoice-${++key}`);
const mail = (type: string, reservationId: string) => call("pms_invoice_mail", { type, reservationId });
const claim = async () => {
  await as(null);
  return (await db.query<{ r: any[] }>("select public.pms_service_invoice_mail_claim(5) r")).rows[0].r;
};
const done = async (id: string, ok: boolean) => {
  await as(null);
  await db.query("select public.pms_service_invoice_mail_done($1,$2,$3,$4)", [id, ok, ok ? null : "rechazado", ok ? "re_1" : null]);
};
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
let next = 5;
const book = async (more: Record<string, unknown> = {}) => {
  await as(ids.user);
  const at = next;
  next += 3;
  return (
    await command({
      type: "reservation.save", guestId: ids.guest, inventoryTypeId: ids.type, unitId: ids.unit, ratePlanId: ids.plan,
      status: "confirmed", arrival: day(at), departure: day(at + 2), adults: 2, children: 1, notes: "", sendInvoice: true, ...more,
    })
  ).id as string;
};
const rows = (rid: string) => admin(`select kind,status,attempts,recipient from pms_private.invoice_mails where reservation_id='${rid}' order by created_at`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;grant usage on schema public to service_role;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  await db.exec(
    `insert into auth.users values('${ids.user}'),('${ids.house}'),('${ids.stranger}');insert into public.organizations(id,name) values('${ids.org}','Tenant A');insert into public.organization_members(organization_id,user_id,role_id,all_properties) values('${ids.org}','${ids.user}',(select id from public.roles where key='owner'),true),('${ids.org}','${ids.house}',(select id from public.roles where key='housekeeping'),true);insert into public.properties(id,organization_id,name,concept,city) values('${ids.prop}','${ids.org}','Hotel A','hotel','Sayulita');insert into public.property_settings(organization_id,property_id,policy,settings_json) values('${ids.org}','${ids.prop}','48 horas','{"rentalMode":"rooms"}');insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values('${ids.type}','${ids.org}','${ids.prop}','Suite','unit',4,100000);insert into public.units(id,organization_id,property_id,inventory_type_id,name) values('${ids.unit}','${ids.org}','${ids.prop}','${ids.type}','101');` +
      `insert into public.rate_plans(id,organization_id,property_id,name) values('${ids.plan}','${ids.org}','${ids.prop}','Base');` +
      `insert into public.guests(id,organization_id,first_name,last_name,email) values('${ids.guest}','${ids.org}','Ana','López','Ana@Example.com'),('${ids.noMail}','${ids.org}','Sin','Correo',null);`,
  );
}, 90000);
afterAll(async () => {
  await db?.close();
});

test("the property keeps its texts for the guest without losing other settings", async () => {
  await as(ids.user);
  const update = { type: "property.update", name: "Hotel A", city: "Sayulita", policy: "48 horas", allowedOverbooking: 0 };
  await command({ ...update, houseRules: " Sin fiestas ", arrivalInfo: "Portón azul", checkIn: "16:00", version: 1 });
  const settings = async () => (await admin("select settings_json s from public.property_settings"))[0].s;
  expect(await settings()).toEqual({ rentalMode: "rooms", houseRules: "Sin fiestas", arrivalInfo: "Portón azul" });
  // Configuración edits the property without these fields: they stay. Empty clears.
  await as(ids.user);
  await command({ ...update, version: 2 });
  expect((await settings()).houseRules).toBe("Sin fiestas");
  await as(ids.user);
  await command({ ...update, arrivalInfo: "", version: 3 });
  expect(await settings()).toMatchObject({ houseRules: "Sin fiestas", arrivalInfo: "" });
  await as(ids.user);
  await expect(command({ ...update, houseRules: "x".repeat(2001), version: 4 })).rejects.toThrow(/TEXT_TOO_LONG/);
});

test("creating a reservation queues one invoice, sent at once by the panel", async () => {
  const rid = await book();
  expect(await rows(rid)).toMatchObject([{ kind: "auto", status: "queued", recipient: "ana@example.com" }]);
  await as(ids.user);
  expect((await mail("state", rid)).last).toMatchObject({ status: "queued", kind: "auto" });
  const payload = await mail("flush", rid);
  expect(payload).toMatchObject({
    recipient: "ana@example.com", guest: "Ana López", locale: "es", lodging: "Suite · 101", adults: 2, children: 1,
    property: { name: "Hotel A", checkIn: "16:00", checkOut: "11:00", policy: "48 horas", houseRules: "Sin fiestas", arrivalInfo: "" },
    items: [{ kind: "room", amountMinor: 200000 }], payments: [],
  });
  expect(await mail("flush", rid)).toBeNull();
  await expect(mail("send", rid)).rejects.toThrow(/JUST_SENT/);
  expect(await claim()).toEqual([]);
  await done(payload.id, true);
  await as(ids.user);
  expect((await mail("state", rid)).last.status).toBe("sent");
  await expect(mail("send", rid)).rejects.toThrow(/JUST_SENT/);
  await admin("update pms_private.invoice_mails set sent_at=now()-interval '1 hour'");
  await as(ids.user);
  expect((await mail("send", rid)).recipient).toBe("ana@example.com");
  expect((await rows(rid)).map((x: any) => x.kind)).toEqual(["auto", "manual"]);
});

test("the cron sends what the panel left, with three tries", async () => {
  const rid = await book();
  expect(await claim()).toEqual([]);
  await admin(`update pms_private.invoice_mails set created_at=now()-interval '1 minute' where reservation_id='${rid}'`);
  for (const status of ["queued", "queued", "failed"]) {
    const [p] = await claim();
    await done(p.id, false);
    expect((await rows(rid))[0].status).toBe(status);
  }
  expect(await claim()).toEqual([]);
  // The button still works after the automatic one gave up.
  await as(ids.user);
  expect(await mail("send", rid)).toMatchObject({ recipient: "ana@example.com" });
});

test("nothing is queued for drafts, guests without e-mail, edits or an unticked box", async () => {
  expect(await rows(await book({ status: "draft" }))).toEqual([]);
  const silent = await book({ guestId: ids.noMail });
  expect(await rows(silent)).toEqual([]);
  await as(ids.user);
  await expect(mail("send", silent)).rejects.toThrow(/NO_GUEST_EMAIL/);
  expect(await rows(await book({ sendInvoice: false }))).toEqual([]);
});

test("a cancelled stay is not sent, and only the right people reach it", async () => {
  const rid = await book();
  await as(ids.user);
  await command({ type: "reservation.transition", id: rid, status: "cancelled", version: 1 });
  expect(await mail("flush", rid)).toBeNull();
  await expect(mail("send", rid)).rejects.toThrow(/RESERVATION_CLOSED/);
  await claim();
  expect((await rows(rid))[0].status).toBe("failed");
  for (const user of [ids.house, ids.stranger]) {
    await as(user);
    await expect(mail("state", rid)).rejects.toThrow();
    await expect(mail("send", rid)).rejects.toThrow();
  }
  await as(ids.user);
  await expect(db.query("select * from pms_private.invoice_mails")).rejects.toThrow();
  await expect(db.query("select public.pms_service_invoice_mail_claim(1)")).rejects.toThrow();
  await expect(db.query("select public.pms_command_before_invoice_mail('{}'::jsonb,'x')")).rejects.toThrow();
});
