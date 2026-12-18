import { expect, test } from "vitest";
import { buildInvoiceEmail, type InvoicePayload } from "@/cala/domain/messaging/invoice-email";

const base: InvoicePayload = {
  id: "m", recipient: "ana@example.com", propertyId: "p",
  property: { name: "Casa <Brisa>", address: "Calle 1", city: "Sayulita", checkIn: "15:00", checkOut: "11:00", policy: "48 horas", houseRules: "Sin fiestas\n<script>x</script>", arrivalInfo: "" },
  guest: "Ana López", locale: "es", code: "EST-1", bookedOn: "2026-12-17", currency: "MXN", arrival: "2026-12-20", departure: "2026-12-23",
  adults: 2, children: 1, totalMinor: 300000, lodging: "Suite · 101",
  items: [{ description: "Alojamiento", amountMinor: 300000, kind: "room" }, { description: "Desayuno", amountMinor: 50000, kind: "charge" }],
  payments: [
    { concept: "prepayment", amountMinor: 100000, method: "transfer", provider: "manual", receivedOn: "2026-12-17" },
    { concept: "deposit", amountMinor: 20000, method: "cash", provider: "manual", receivedOn: "2026-12-17" },
  ],
};

test("shows times, sums and the property's texts, escaped", () => {
  const { subject, html, text } = buildInvoiceEmail(base);
  expect(subject).toBe("Tu reserva en Casa <Brisa> · EST-1");
  expect(text).toContain("desde las 15:00");
  expect(text).toContain("hasta las 11:00");
  expect(text).toContain("Total de la estancia: $3,500.00");
  expect(text).toContain("Total pagado: $1,000.00");
  expect(text).toContain("Saldo pendiente: $2,500.00");
  expect(text).toContain("Depósito en garantía (reembolsable): $200.00");
  expect(text).toContain("Alojamiento · 3 noches: $3,000.00");
  expect(html).toContain("Sin fiestas<br>&lt;script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("Cómo llegar");
});

test("writes to foreign guests in English and says when it is paid", () => {
  const { text } = buildInvoiceEmail({ ...base, locale: "en", items: [], payments: [{ concept: null, amountMinor: 300000, method: "card", provider: null, receivedOn: "2026-12-17" }] });
  expect(text).toContain("from 15:00");
  expect(text).toContain("Payment · Thu, December 17, 2026 · Card");
  expect(text).toContain("Paid in full");
  expect(text).toContain("House rules");
  expect(text).not.toMatch(/Llegada|Saldo|noche/);
});
