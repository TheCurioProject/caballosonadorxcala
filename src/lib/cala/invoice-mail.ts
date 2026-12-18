import { buildInvoiceEmail, type InvoicePayload } from "@/cala/domain/messaging/invoice-email";
import { mailConfigured, postEmail } from "./guest-mail";
import { serviceRpc } from "./service-rpc";

/** Sends one claimed invoice and records the outcome. */
export async function deliverInvoice(p: InvoicePayload) {
  let providerId: string | null;
  try {
    const { subject, html, text } = buildInvoiceEmail(p);
    providerId = await postEmail({
      to: p.recipient,
      propertyId: p.propertyId,
      propertyName: p.property.name,
      subject,
      html,
      text,
      // A retry of the same send never reaches the guest twice.
      idempotencyKey: `cala-invoice-${p.id}`,
    });
  } catch (error) {
    const failure = error instanceof Error ? error.message : "No se pudo enviar.";
    await done(p.id, false, failure, null);
    return { ok: false as const, failure };
  }
  // Already with the guest: if this can't be noted, it is not reported as a failure.
  await done(p.id, true, null, providerId);
  return { ok: true as const };
}

const done = (mail: string, ok: boolean, error_text: string | null, provider_ref: string | null) =>
  serviceRpc("pms_service_invoice_mail_done", { mail, ok, error_text, provider_ref }).catch(() =>
    console.error("[CALA invoice mail] status unavailable", mail),
  );

/** Every minute: invoices of new reservations that the panel did not send at once. */
export async function invoiceMailCron(max = 3) {
  if (!mailConfigured()) return { sent: 0, failed: 0 };
  const claimed = await serviceRpc<InvoicePayload[]>("pms_service_invoice_mail_claim", { max_items: max });
  let sent = 0,
    failed = 0;
  for (const p of claimed ?? []) {
    if ((await deliverInvoice(p)).ok) sent++;
    else failed++;
  }
  return { sent, failed };
}
