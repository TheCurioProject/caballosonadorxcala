"use client";
import { useState } from "react";
import { useWorkspace } from "@/cala/features/workspace/context";
import { addedNights, availability, consuming, unitAvailable } from "@/cala/domain/inventory/availability";
import { agreedTotal, priceStay, sameStay, type StayPricing } from "@/cala/domain/reservations/pricing";
import { moneyInput } from "@/cala/domain/shared/money";
import { nights } from "@/cala/domain/shared/dates";
import type { Reservation } from "@/cala/domain/model";
import { money } from "@/cala/lib/format";
import { useI18n } from "@/cala/lib/i18n";

type Stay = {
  inventoryTypeId: string;
  unitId: string | null;
  ratePlanId: string;
  arrival: string;
  departure: string;
};

/**
 * Room and accommodation type of a stay: every room of the property, the taken
 * ones marked. Choosing a room sets its type; the type alone leaves it unassigned.
 */
export function RoomFields({
  typeId,
  unitId,
  arrival,
  departure,
  reservation,
  onChange,
}: {
  typeId: string;
  unitId: string;
  arrival: string;
  departure: string;
  /** The stay being edited: its own nights are not asked for again. */
  reservation?: Reservation;
  onChange: (next: { typeId: string; unitId: string }) => void;
}) {
  const { data } = useWorkspace();
  const { t } = useI18n();
  const currency = data.properties.find(
    (p) => p.id === data.currentPropertyId,
  )?.currency;
  const types = data.inventoryTypes.filter(
    (type) => type.propertyId === data.currentPropertyId,
  );
  const valid = departure > arrival;
  const excludeId = reservation?.id;
  const held = reservation && consuming(reservation) ? reservation : undefined;
  const missing = (id: string | null) =>
    addedNights(held, {
      inventoryTypeId:
        data.units.find((u) => u.id === id)?.inventoryTypeId ?? typeId,
      unitId: id,
      arrival,
      departure,
    });
  const free = (id: string) =>
    !valid ||
    missing(id).every((n) =>
      unitAvailable(data, id, n.arrival, n.departure, excludeId),
    );
  let left: number | null = null;
  if (valid && !unitId)
    try {
      for (const n of missing(null))
        left = Math.min(
          left ?? Infinity,
          availability(data, typeId, n.arrival, n.departure, excludeId).available,
        );
    } catch {
      // Inactive type or dates out of range: the server explains it on saving.
    }
  return (
    <>
      <label className="field">
        <span>{t("Habitación o unidad")}</span>
        <select
          value={unitId}
          onChange={(event) => {
            const unit = data.units.find((u) => u.id === event.target.value);
            onChange({
              typeId: unit?.inventoryTypeId ?? typeId,
              unitId: unit?.id ?? "",
            });
          }}
        >
          <option value="">{t("Asignar más tarde")}</option>
          {types.map((type) => {
            const units = data.units.filter(
              (u) => u.inventoryTypeId === type.id && (u.active || u.id === unitId),
            );
            return units.length ? (
              <optgroup key={type.id} label={type.name}>
                {units.map((unit) => {
                  const open = free(unit.id);
                  return (
                    <option
                      key={unit.id}
                      value={unit.id}
                      disabled={!open && unit.id !== unitId}
                    >
                      {unit.name}
                      {open ? "" : ` · ${t("Ocupada")}`}
                    </option>
                  );
                })}
              </optgroup>
            ) : null;
          })}
        </select>
        {unitId && !free(unitId) ? (
          <small role="alert">
            {t("Esta habitación está ocupada o bloqueada en esas fechas.")}
          </small>
        ) : unitId &&
          valid &&
          !unitAvailable(data, unitId, arrival, departure, excludeId) ? (
          <small>
            {t("Otro calendario o bloqueo también marca estas fechas. Puedes guardar los cambios; comprueba que no sea otra reserva.")}
          </small>
        ) : left !== null && left <= 0 ? (
          <small role="alert">
            {t("No quedan habitaciones de este tipo en esas fechas.")}
          </small>
        ) : null}
      </label>
      <label className="field">
        <span>{t("Tipo de alojamiento")}</span>
        <select
          value={typeId}
          onChange={(event) =>
            onChange({ typeId: event.target.value, unitId: "" })
          }
        >
          {types.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name} · {money(type.baseRateMinor, currency)} / {t("noche")}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

/**
 * Price of a stay: the calendar's rates or an agreed one. An existing stay whose
 * total is not what the rates give today keeps its agreed price until changed.
 */
export function useStayPrice(stay: Stay, reservation?: Reservation) {
  const { data, can } = useWorkspace();
  const editable = can("finance.write") && can("finance.read");
  const held =
    reservation && consuming(reservation) ? reservation : undefined;
  const quoteOf = (s: Stay) => {
    try {
      return {
        total: priceStay(
          data,
          reservation?.propertyId ?? data.currentPropertyId,
          s.inventoryTypeId,
          s.ratePlanId,
          s.arrival,
          s.departure,
          !(held && held.unitId === s.unitId && sameStay(held, s)),
        ).totalMinor,
        problem: "",
      };
    } catch (e) {
      return { total: null, problem: e instanceof Error ? e.message : "" };
    }
  };
  const [pricing, setPricing] = useState<StayPricing>(() =>
    editable &&
    reservation &&
    quoteOf(reservation).total !== reservation.totalMinor
      ? { mode: "total", amount: moneyInput(reservation.totalMinor) }
      : { mode: "rates", amount: "" },
  );
  const quote = quoteOf(stay);
  const count =
    stay.departure > stay.arrival
      ? nights(stay.arrival, stay.departure).length
      : 0;
  let agreed: number | undefined,
    error = "";
  try {
    agreed = agreedTotal(pricing, count);
  } catch (e) {
    error = e instanceof Error ? e.message : "";
  }
  return {
    editable,
    pricing,
    setPricing,
    quote,
    nights: count,
    /** What to send as totalMinor: undefined follows the rates. */
    agreed,
    /** Why the written price can't be used. */
    error,
    total: pricing.mode === "rates" ? quote.total : (agreed ?? null),
    currency:
      reservation?.currency ??
      data.properties.find((p) => p.id === data.currentPropertyId)?.currency,
    datesChanged:
      !!reservation &&
      (reservation.arrival !== stay.arrival ||
        reservation.departure !== stay.departure),
  };
}

export function PriceFields({
  price,
}: {
  price: ReturnType<typeof useStayPrice>;
}) {
  const { t } = useI18n();
  const { pricing, setPricing, quote, nights: count } = price;
  const fmt = (n: number) => money(n, price.currency);
  if (!price.editable) return null;
  const manual = pricing.mode !== "rates";
  return (
    <div className="stay-price field-full">
      <div className="stay-price-grid">
        <label className="field">
          <span>{t("Precio de la estancia")}</span>
          <select
            value={pricing.mode}
            onChange={(event) => {
              const mode = event.target.value as StayPricing["mode"];
              // Starts from the current price, so only the difference is typed.
              const from = price.total ?? quote.total;
              setPricing({
                mode,
                amount:
                  mode === "rates" || from === null || !count
                    ? ""
                    : moneyInput(
                        mode === "night" ? Math.round(from / count) : from,
                      ),
              });
            }}
          >
            <option value="rates">{t("Según las tarifas")}</option>
            <option value="total">{t("Precio manual · total")}</option>
            <option value="night">{t("Precio manual · por noche")}</option>
          </select>
        </label>
        {manual && (
          <label className="field">
            <span>
              {pricing.mode === "night"
                ? t("Precio por noche")
                : t("Total de la estancia")}{" "}
              ({price.currency})
            </span>
            <input
              type="text"
              inputMode="decimal"
              value={pricing.amount}
              onChange={(event) =>
                setPricing({ ...pricing, amount: event.target.value })
              }
              placeholder="0.00"
              aria-invalid={!!price.error}
            />
          </label>
        )}
      </div>
      <p className="stay-price-total" aria-live="polite">
        {price.total === null ? (
          t((manual && price.error) || quote.problem)
        ) : (
          <>
            {t("Total")}: <strong>{fmt(price.total)}</strong>{" "}
            <small>
              {t("Impuestos incluidos")}
              {manual && quote.total !== null && quote.total !== price.total
                ? ` · ${t("Según las tarifas")}: ${fmt(quote.total)}`
                : ""}
            </small>
          </>
        )}
      </p>
      {manual && pricing.mode === "total" && price.datesChanged && (
        <p className="notice">
          {t("Cambiaste las fechas: revisa que el precio total siga siendo el correcto.")}
        </p>
      )}
    </div>
  );
}
