import { conceptOf, methodLabel, summarizePayments } from "@/cala/domain/reservations/payments";
import type { Payment, PaymentConcept } from "@/cala/domain/model";
import { richText, escapeHtml as e } from "./guest-email";

/** What pms_private.invoice_payload gives for one invoice e-mail. */
export interface InvoicePayload {
  id: string;
  recipient: string;
  propertyId: string;
  property: {
    name: string;
    address: string | null;
    city: string | null;
    checkIn: string;
    checkOut: string;
    policy: string;
    houseRules: string;
    arrivalInfo: string;
  };
  guest: string;
  locale: "es" | "en";
  code: string;
  bookedOn: string;
  currency: string;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  totalMinor: number;
  lodging: string | null;
  items: { description: string; amountMinor: number; kind: string }[];
  payments: { concept: PaymentConcept | null; amountMinor: number; method: string | null; provider: string | null; receivedOn: string }[];
}

const es = {
  subject: (p: string, c: string) => `Tu reserva en ${p} · ${c}`,
  hello: (g: string, p: string) => `Hola ${g}, gracias por reservar en ${p}. Este es el detalle de tu estancia.`,
  title: "Comprobante de reserva",
  arrival: "Llegada",
  departure: "Salida",
  from: (h: string) => `desde las ${h}`,
  until: (h: string) => `hasta las ${h}`,
  lodging: "Alojamiento",
  guests: "Huéspedes",
  nights: (n: number) => `${n} ${n === 1 ? "noche" : "noches"}`,
  total: "Total de la estancia",
  payments: "Pagos recibidos",
  paid: "Total pagado",
  balance: "Saldo pendiente",
  due: (d: string) => `A liquidar a la llegada · ${d}`,
  settled: "Pagado en su totalidad",
  deposit: "Depósito en garantía (reembolsable)",
  info: "Información de tu estancia",
  instructions: "Cómo llegar",
  rules: "Reglas de la casa",
  policy: "Política de cancelación",
  fiscal: "No es un comprobante fiscal.",
  reply: "Responde a este correo si necesitas algo.",
};
const en: typeof es = {
  subject: (p, c) => `Your booking at ${p} · ${c}`,
  hello: (g, p) => `Hi ${g}, thank you for booking at ${p}. Here are the details of your stay.`,
  title: "Booking invoice",
  arrival: "Check-in",
  departure: "Check-out",
  from: (h) => `from ${h}`,
  until: (h) => `until ${h}`,
  lodging: "Accommodation",
  guests: "Guests",
  nights: (n) => `${n} ${n === 1 ? "night" : "nights"}`,
  total: "Total of the stay",
  payments: "Payments received",
  paid: "Total paid",
  balance: "Balance due",
  due: (d) => `Due on arrival · ${d}`,
  settled: "Paid in full",
  deposit: "Security deposit (refundable)",
  info: "About your stay",
  instructions: "Getting there",
  rules: "House rules",
  policy: "Cancellation policy",
  fiscal: "This is not a tax invoice.",
  reply: "Reply to this e-mail if you need anything.",
};
const CONCEPTS: Record<PaymentConcept, [string, string]> = {
  prepayment: ["Anticipo", "Prepayment"],
  payment: ["Pago", "Payment"],
  refund: ["Reembolso", "Refund"],
  deposit: ["Depósito en garantía", "Security deposit"],
  deposit_return: ["Devolución de depósito", "Deposit returned"],
};
const METHODS_EN: Record<string, string> = {
  cash: "Cash",
  transfer: "Bank transfer",
  card: "Card",
  tokenized: "Card",
  ota: "Collected by the booking platform",
  other: "Other",
  imported_unverified: "Imported",
};

/** Subject, HTML and text of the invoice, with the same sums as the one on screen. */
export function buildInvoiceEmail(p: InvoicePayload) {
  const english = p.locale === "en";
  const t = english ? en : es;
  const locale = english ? "en-US" : "es-MX";
  const money = (n: number) => new Intl.NumberFormat(locale, { style: "currency", currency: p.currency }).format(n / 100);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
  const method = (m: string | null, provider: string | null) =>
    [m, provider].map((k) => (k ? ((english ? METHODS_EN[k] : undefined) ?? methodLabel[k]) : undefined)).find(Boolean) ?? (english ? "Other" : "Otro");
  const nights = Math.max(1, Math.round((Date.parse(p.departure) - Date.parse(p.arrival)) / 86_400_000));
  // "Alojamiento" is CALA's own wording of the room charge; the rest is the host's.
  const items = (p.items.length ? p.items : [{ description: "", amountMinor: p.totalMinor, kind: "room" }]).map((i) => ({
    label: i.kind === "room" ? `${t.lodging} · ${t.nights(nights)}` : i.description,
    amount: money(i.amountMinor),
  }));
  const total = p.items.length ? p.items.reduce((sum, i) => sum + i.amountMinor, 0) : p.totalMinor;
  const summary = summarizePayments(p.payments.map((x) => ({ concept: x.concept ?? undefined, amountMinor: x.amountMinor, status: "succeeded" }) as Payment));
  const received = p.payments
    .map((x) => ({ ...x, concept: conceptOf({ concept: x.concept ?? undefined }) }))
    .filter((x) => x.concept === "prepayment" || x.concept === "payment" || x.concept === "refund")
    .map((x) => ({
      label: `${CONCEPTS[x.concept][english ? 1 : 0]} · ${day(x.receivedOn)} · ${method(x.method, x.provider)}`,
      amount: `${x.concept === "refund" ? "−" : ""}${money(x.amountMinor)}`,
    }));
  const balance = total - summary.paidMinor;
  const sums: { label: string; amount: string; note?: string; strong?: boolean }[] = [
    { label: t.total, amount: money(total), strong: true },
    ...(summary.paidMinor > 0 ? [{ label: t.paid, amount: money(summary.paidMinor) }] : []),
    balance > 0
      ? { label: t.balance, amount: money(balance), note: t.due(day(p.arrival)), strong: true }
      : { label: t.settled, amount: money(0), strong: true },
    ...(summary.depositHeldMinor > 0 ? [{ label: t.deposit, amount: money(summary.depositHeldMinor) }] : []),
  ];
  const stay = [
    [t.arrival, `${day(p.arrival)}, ${t.from(p.property.checkIn)}`],
    [t.departure, `${day(p.departure)}, ${t.until(p.property.checkOut)}`],
    ...(p.lodging ? [[t.lodging, p.lodging]] : []),
    [t.guests, String(p.adults + p.children)],
  ];
  const info = [
    [t.instructions, p.property.arrivalInfo],
    [t.rules, p.property.houseRules],
    [t.policy, p.property.policy],
  ].filter(([, text]) => text.trim());
  const address = [p.property.address, p.property.city].filter((x) => x?.trim()).join(", ");
  const subject = t.subject(p.property.name, p.code).replace(/\s+/g, " ").slice(0, 300);

  const line = (label: string, amount: string, strong = false, note = "") =>
    `<tr><td style="padding:9px 12px 9px 0;border-bottom:1px solid #e6e0d4;font-size:14px;line-height:1.45;color:#102a2a${strong ? ";font-weight:700" : ""}">${e(label)}${note ? `<br><span style="font-size:12px;font-weight:400;color:#69645b">${e(note)}</span>` : ""}</td><td align="right" valign="top" style="padding:9px 0;border-bottom:1px solid #e6e0d4;font-size:14px;white-space:nowrap;color:#102a2a${strong ? ";font-weight:700" : ""}">${e(amount)}</td></tr>`;
  const table = (rows: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px">${rows}</table>`;
  const heading = (text: string) => `<h2 style="margin:0 0 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#69645b">${e(text)}</h2>`;
  const html = `<!doctype html><html lang="${p.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4efe9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4efe9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fffdf8;border-radius:12px;overflow:hidden">
<tr><td style="padding:26px 28px;background:#102a2a;color:#fffdf8"><div style="font-size:20px;font-weight:700">${e(p.property.name)}</div>${address ? `<div style="margin-top:4px;font-size:13px;color:#d8ccb9">${e(address)}</div>` : ""}<div style="margin-top:16px;font-size:13px;color:#d8ccb9">${e(t.title)} · INV-${e(p.code)} · ${e(day(p.bookedOn))}</div></td></tr>
<tr><td style="padding:26px 28px 6px">
<p style="margin:0 0 20px;font-size:16px;line-height:1.6;color:#102a2a">${e(t.hello(p.guest, p.property.name))}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;background:#f5f2ea;border-radius:8px"><tr><td style="padding:10px 16px">${stay.map(([k, v]) => `<p style="margin:6px 0;font-size:14px;line-height:1.5;color:#102a2a"><span style="color:#69645b">${e(k)}:</span> <strong>${e(v)}</strong></p>`).join("")}</td></tr></table>
${table(items.map((i) => line(i.label, i.amount)).join(""))}
${received.length ? heading(t.payments) + table(received.map((i) => line(i.label, i.amount)).join("")) : ""}
${table(sums.map((i) => line(i.label, i.amount, i.strong, i.note)).join(""))}
${info.length ? `<h2 style="margin:6px 0 14px;font-size:17px;color:#102a2a">${e(t.info)}</h2>${info.map(([k, v]) => `${heading(k)}<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#102a2a">${richText(v.trim())}</p>`).join("")}` : ""}
</td></tr>
<tr><td style="padding:14px 28px 24px;font-size:12px;line-height:1.6;color:#69645b">${e(t.reply)}<br>${e(t.fiscal)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    t.hello(p.guest, p.property.name),
    `${t.title} INV-${p.code}`,
    stay.map(([k, v]) => `${k}: ${v}`).join("\n"),
    items.map((i) => `${i.label}: ${i.amount}`).join("\n"),
    received.length ? `${t.payments}\n${received.map((i) => `${i.label}: ${i.amount}`).join("\n")}` : "",
    sums.map((i) => `${i.label}: ${i.amount}${i.note ? ` (${i.note})` : ""}`).join("\n"),
    ...info.map(([k, v]) => `${k}\n${v.trim()}`),
    `${t.reply}\n${t.fiscal}`,
    `— ${p.property.name}${address ? `, ${address}` : ""}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}
