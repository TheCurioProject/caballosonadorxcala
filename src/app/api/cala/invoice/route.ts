import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { InvoicePayload } from "@/cala/domain/messaging/invoice-email";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { requireCalaAccess } from "@/lib/cala/access";
import { mailConfigured } from "@/lib/cala/guest-mail";
import { deliverInvoice } from "@/lib/cala/invoice-mail";
import { limits, throttle } from "@/lib/cala/throttle";
export const dynamic = "force-dynamic";

/** The invoice by e-mail: its state, the queued automatic send and the button. */
const where = z.object({ propertyId: z.uuid(), reservationId: z.uuid() });
const input = where.extend({ action: z.enum(["flush", "send"]) });

const REFUSALS: Record<string, [number, string]> = {
  NO_GUEST_EMAIL: [422, "El huésped no tiene un correo válido. Agrégalo en «Editar datos del huésped»."],
  RESERVATION_CLOSED: [409, "Esta reserva está cancelada: ya no se envía su invoice."],
  JUST_SENT: [409, "El invoice se acaba de enviar. Espera un momento antes de reenviarlo."],
  NOT_FOUND: [404, "La reserva ya no existe. Recarga la vista."],
};

async function run<T>(client: SupabaseClient, command: Record<string, unknown>) {
  const { data, error } = await client.rpc("pms_invoice_mail", { command });
  if (error) {
    const known = REFUSALS[error.message];
    if (known) throw new DomainError(error.message, known[1], known[0]);
    if (error.code === "42501") throw new DomainError("FORBIDDEN", "Tu rol no puede enviar el invoice.", 403);
    console.error("[CALA invoice mail]", error.code, error.message.slice(0, 80));
    throw new DomainError("INVOICE_MAIL_UNAVAILABLE", "No se pudo completar. Inténtalo de nuevo.", 503);
  }
  return data as T;
}

type State = { recipient: string | null; last: Record<string, unknown> | null };

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const asked = where.parse({ propertyId: query.get("propertyId"), reservationId: query.get("reservationId") });
    const { client, organizationId } = await requireCalaAccess();
    const state = await run<State>(client as unknown as SupabaseClient, { type: "state", organizationId, ...asked });
    return NextResponse.json({ ...state, ready: mailConfigured() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const { action, propertyId, reservationId } = input.parse(await body(request));
    const access = await requireCalaAccess();
    invariant(mailConfigured(), "MAIL_UNAVAILABLE", "El envío de correos no está disponible por ahora.", 503);
    const { organizationId } = access;
    const client = access.client as unknown as SupabaseClient;
    const command = { organizationId, propertyId, reservationId };
    await throttle(limits.outside("invoice-mail", organizationId, 100));
    const payload = await run<InvoicePayload | null>(client, { type: action, ...command });
    const sent = payload ? await deliverInvoice(payload) : null;
    if (action === "send" && sent && !sent.ok) throw new DomainError("SEND_FAILED", sent.failure, 502);
    return NextResponse.json({ ...(await run<State>(client, { type: "state", ...command })), ready: true });
  } catch (error) {
    return failure(error);
  }
}
