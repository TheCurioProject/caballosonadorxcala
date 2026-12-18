"use client";
import { useCallback, useEffect, useState } from "react";
import { api, useWorkspace } from "@/cala/features/workspace/context";
import { Icon } from "@/cala/components/ui/primitives";
import { dateTime } from "@/cala/lib/format";
import { useI18n } from "@/cala/lib/i18n";
import type { Reservation } from "@/cala/domain/model";

type MailState = {
  ready: boolean;
  recipient: string | null;
  last: {
    status: "queued" | "sending" | "sent" | "failed";
    kind: "auto" | "manual";
    recipient: string;
    failure: string | null;
    at: string;
  } | null;
};

/**
 * Sends the invoice to the guest and tells whether it left. Opening the invoice
 * of a new reservation sends the queued automatic one right away (if nobody
 * opens it, the cron does it within a minute or two).
 */
export function InvoiceMail({ reservation: r }: { reservation: Reservation }) {
  const { can, notify } = useWorkspace();
  const { t } = useI18n();
  const [state, setState] = useState<MailState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const allowed = can("reservation.write") && can("guest.pii.read");
  const query = `/api/invoice?propertyId=${r.propertyId}&reservationId=${r.id}`;
  const post = useCallback(
    (action: "flush" | "send") =>
      api<MailState>(
        "/api/invoice",
        {
          method: "POST",
          body: JSON.stringify({ action, propertyId: r.propertyId, reservationId: r.id }),
        },
        { kind: "save", label: "Enviando invoice…" },
      ),
    [r.propertyId, r.id],
  );
  const status = state?.last?.status;
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    const load = async () => {
      let next = await api<MailState>(query);
      // A failed automatic send waits for the cron; a fresh one goes out now.
      if (next.ready && next.last?.status === "queued" && !next.last.failure)
        next = await post("flush");
      if (live) setState(next);
    };
    const timer = setTimeout(
      () => void load().catch((e) => live && setError(e instanceof Error ? e.message : "")),
      status === "sending" ? 3000 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // "sending" (another tab or the cron has it): asks again until it ends.
  }, [allowed, query, post, status]);
  if (!allowed) return null;

  const last = state?.last;
  const closed = r.status === "cancelled" || r.status === "no_show";
  const line = busy || status === "sending"
    ? t("Enviando invoice…")
    : last?.status === "sent"
      ? t("Enviado a {email} · {date}", { email: last.recipient, date: dateTime(last.at) })
      : last?.status === "queued"
        ? t("Se enviará en unos minutos a {email}", { email: last.recipient })
        : last?.status === "failed"
          ? `${t("No se pudo enviar el invoice.")} ${t(last.failure ?? "")}`
          : state && !state.recipient
            ? t("El huésped no tiene correo: agrégalo en «Editar datos del huésped».")
            : state && !state.ready
              ? t("El envío de correos no está disponible por ahora.")
              : "";
  return (
    <>
      <button
        type="button"
        className="button primary"
        disabled={busy || closed || !state?.ready || !state.recipient || status === "sending"}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            const next = await post("send");
            setState(next);
            notify(t("Invoice enviado a {email}", { email: next.recipient ?? "" }), "success");
          } catch (e) {
            setError(e instanceof Error ? e.message : t("No se pudo enviar el invoice."));
            setState(await api<MailState>(query).catch(() => state));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Icon name={busy ? "spinner" : "email"} />
        {last?.status === "sent" ? t("Reenviar por correo") : t("Enviar por correo")}
      </button>
      {(error || line) && (
        <p
          className={"invoice-mail-status" + (error || last?.status === "failed" ? " is-error" : "")}
          role={error ? "alert" : "status"}
        >
          {error ? t(error) : line}
        </p>
      )}
    </>
  );
}
