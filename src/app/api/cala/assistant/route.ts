import { NextResponse } from "next/server";
import { z } from "zod";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { requireCalaAccess } from "@/lib/cala/access";
import { ask, feedback, status } from "@/lib/cala/ai/assistant";
import { insightSchema } from "@/lib/cala/ai/consult";
import { MAX_QUESTION } from "@/lib/cala/ai/guard";
import { limits, throttle } from "@/lib/cala/throttle";
export const dynamic = "force-dynamic";

/**
 * The AI assistant of the panel (Asistente CALA → Pregúntale a CALA). Every
 * plan, also in read-only mode: that is when help is needed. The person and
 * the workspace come from the session Postgres verifies; the daily limit,
 * blocks and budget are decided there too (pms_service_ai_*).
 */
const turn = z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000), sig: z.string().max(100).optional() });
const input = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status") }),
  z.object({
    type: z.literal("ask"),
    question: z.string().trim().min(2).max(MAX_QUESTION),
    history: z.array(turn).max(24).default([]),
    locale: z.enum(["es", "en"]).default("es"),
    path: z.string().regex(/^[a-z-]{0,30}$/).default(""),
    screen: z.string().trim().max(60).regex(/^[\p{L}\p{N} &,.()\-/]*$/u).optional(),
    // The consultant: what the person chose, and the numbers they allowed (numbers and fixed codes only).
    consult: z.enum(["account", "general"]).optional(),
    insight: insightSchema.optional(),
  }),
  z.object({ type: z.literal("feedback"), id: z.number().int().positive(), useful: z.boolean() }),
]);
const noStore = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const command = input.parse(await body(request));
    const { user, organizationId } = await requireCalaAccess();
    if (command.type === "status") return NextResponse.json(await status(user.id, organizationId), { headers: noStore });
    if (command.type === "feedback") {
      await feedback(user.id, command.id, command.useful);
      return NextResponse.json({ ok: true }, { headers: noStore });
    }
    // Bursts are not questions: a handful a minute per person.
    await throttle(limits.outside("ai-ask", user.id, 8, 60));
    const reply = await ask(user.id, organizationId, command);
    return NextResponse.json(reply, { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}
