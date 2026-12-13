import { NextResponse } from "next/server";
import { z } from "zod";
import { body, failure } from "@/cala/infrastructure/http/server";
import { DomainError } from "@/cala/domain/shared/errors";
import { assertOrigin } from "@/cala/lib/runtime";
import { requireCalaAccess } from "@/lib/cala/access";
import { checkModel, tryQuestion } from "@/lib/cala/ai/assistant";
import { learnOnce } from "@/lib/cala/ai/playbook";
import { AI_MODELS } from "@/lib/cala/ai/models";
import { aiConfigured } from "@/lib/cala/ai/provider";
import { limits, throttle } from "@/lib/cala/throttle";
export const dynamic = "force-dynamic";

/**
 * Salud de IA (Ajustes → Sistema): the assistant's health, spending, people,
 * blocks and what the consultant knows. Owners and administrators only:
 * cala_ai_health / cala_ai_learn check the role in Postgres.
 */
type Client = Awaited<ReturnType<typeof requireCalaAccess>>["client"];
const messages: Record<string, [string, number]> = {
  FORBIDDEN: ["Solo el propietario o un administrador ven Salud de IA.", 403],
  NOT_FOUND: ["Ya no existe.", 404],
  VALIDATION: ["Revisa los datos.", 400],
};
async function rpc<T = unknown>(client: Client, name: "cala_ai_health" | "cala_ai_learn", org: string, command: Record<string, unknown>) {
  const { data, error } = await (client.rpc as unknown as (fn: string, args: object) => Promise<{ data: T; error: { message: string } | null }>)(name, { org, command });
  if (error) {
    const code = Object.keys(messages).find((k) => error.message.includes(k));
    if (code) throw new DomainError(code, messages[code][0], messages[code][1]);
    if (/ai_sources_url_check|check constraint/i.test(error.message)) throw new DomainError("VALIDATION", "Revisa la dirección: debe empezar con https://.", 400);
    console.error("[CALA ai-health]", name, error.message);
    throw new DomainError("AI_HEALTH_UNAVAILABLE", "Salud de IA no está disponible. ¿Se aplicó la migración 20261214000000_ai_assistant?", 503);
  }
  return data;
}
const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const { client, organizationId } = await requireCalaAccess();
    const query = new URL(request.url).searchParams;
    const view = z.enum(["ai", "ai_events", "ai_learn"]).parse(query.get("view") ?? "ai");
    if (view === "ai")
      return NextResponse.json({ ...((await rpc(client, "cala_ai_health", organizationId, { type: "read" })) as object), configured: aiConfigured() }, { headers: noStore });
    if (view === "ai_learn") return NextResponse.json(await rpc(client, "cala_ai_learn", organizationId, { type: "read" }), { headers: noStore });
    const group = z.enum(["", "answers", "security", "errors", "limits", "checks"]).parse(query.get("group") ?? "");
    return NextResponse.json(await rpc(client, "cala_ai_health", organizationId, { type: "events", group }), { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}

const id = z.string().uuid();
const input = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ai.save"),
    enabled: z.boolean().optional(),
    model: z.enum(AI_MODELS.map((m) => m.id) as [string, ...string[]]).optional(),
    dailyBudget: z.number().int().min(0).max(5_000_000).optional(),
    saveAt: z.number().int().min(10).max(100).optional(),
    dailyLimit: z.number().int().min(0).max(500).optional(),
    strikes: z.number().int().min(1).max(20).optional(),
    blockHours: z.number().int().min(1).max(720).optional(),
    repeatDays: z.number().int().min(1).max(90).optional(),
  }),
  z.object({ type: z.literal("ai.unblock"), id }),
  z.object({ type: z.literal("ai.tip"), id: z.number().int().positive(), status: z.enum(["published", "retired"]) }),
  z.object({ type: z.literal("ai.learn.settings"), enabled: z.boolean().optional(), review: z.boolean().optional() }),
  z.object({
    type: z.literal("ai.source"),
    id: z.number().int().positive().optional(),
    url: z.string().trim().max(300).regex(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/\S{0,300})?$/).optional(),
    label: z.string().trim().min(1).max(80).optional(),
    lang: z.enum(["es", "en"]).optional(),
    active: z.boolean().optional(),
    now: z.boolean().optional(),
  }),
  z.object({ type: z.literal("ai.source.delete"), id: z.number().int().positive() }),
  z.object({ type: z.literal("ai.learn.run") }),
  z.object({ type: z.literal("ai.check") }),
  z.object({ type: z.literal("ai.try"), question: z.string().trim().min(2).max(600), locale: z.enum(["es", "en"]).default("es") }),
]);

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const command = input.parse(await body(request));
    const { client, user, organizationId: org } = await requireCalaAccess();
    const { type: _type, ...rest } = command;
    void _type;
    switch (command.type) {
      case "ai.save":
        await rpc(client, "cala_ai_health", org, { type: "save", ...rest });
        break;
      case "ai.unblock":
        await rpc(client, "cala_ai_health", org, { type: "unblock", id: command.id });
        break;
      case "ai.tip":
        await rpc(client, "cala_ai_learn", org, { type: "tip", id: command.id, status: command.status });
        break;
      case "ai.learn.settings":
        await rpc(client, "cala_ai_learn", org, { type: "settings", enabled: command.enabled, review: command.review });
        break;
      case "ai.source":
        if (!command.id && (!command.url || !command.label)) throw new DomainError("VALIDATION", "Escribe la dirección y un nombre.", 400);
        await rpc(client, "cala_ai_learn", org, { type: "source", ...rest });
        break;
      case "ai.source.delete":
        await rpc(client, "cala_ai_learn", org, { type: "source.delete", id: command.id });
        break;
      case "ai.learn.run":
        // Checks the role first: reading costs a few neurons.
        await rpc(client, "cala_ai_learn", org, { type: "read" });
        await throttle(limits.outside("ai-learn", user.id, 3, 300));
        return NextResponse.json({ ok: true, result: await learnOnce({ force: true }) });
      case "ai.check":
      case "ai.try":
        await rpc(client, "cala_ai_health", org, { type: "read" });
        // Each one asks the model: a few a minute.
        await throttle(limits.outside("ai-owner", user.id, 10, 60));
        if (command.type === "ai.check") return NextResponse.json({ ok: true, result: await checkModel() });
        return NextResponse.json({ ok: true, result: await tryQuestion(user.id, command.question, command.locale) });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
