/**
 * What the assistant's consultant reads about a business, built in the
 * browser from the snapshot the panel already holds (no extra query, no extra
 * server work) and only after the person says yes.
 *
 * Numbers and fixed codes only: no guest, no name of a person, no e-mail, no
 * phone, no message, no payment detail. The advisor's recommendations travel
 * as its own sentence templates with their values; the server accepts a
 * template only if it is one of the advisor's (advisorEnglish), so nothing
 * typed in the browser reaches the model as an instruction.
 */
import type { Snapshot } from "@/cala/domain/model";
import { addDays } from "../shared/dates";
import { runAdvisor } from "./advisor";
import { performance } from "./performance";

export const SETUP_CHECKS = [
  "property_details",
  "policy",
  "units",
  "base_rates",
  "custom_prices",
  "min_stay",
  "calendars",
  "calendar_errors",
  "booking_page",
  "guest_mail",
  "templates",
  "guest_emails",
  "market_data",
  "team",
] as const;
export type SetupCheck = (typeof SETUP_CHECKS)[number];

export const INSIGHT_SOURCES = ["direct", "website", "airbnb", "booking", "expedia", "vrbo", "phone", "walk_in", "email", "whatsapp", "other"] as const;

export interface Insight {
  concept: string;
  currency: string;
  properties: number;
  units: number;
  metrics: {
    /** 0–1 shares; money in major units of `currency`; null when there is no data. */
    occupancy90: number | null;
    booked30: number | null;
    booked90: number | null;
    adr90: number | null;
    revpar90: number | null;
    stayNights: number | null;
    leadDays: number | null;
    directShare: number | null;
    cancellationRate: number | null;
    bookings90: number;
    weekendOccupancy: number | null;
    weekdayOccupancy: number | null;
  };
  channels: { source: string; share: number }[];
  /** What is missing ("false") or done ("true"); absent when it does not apply. */
  setup: Partial<Record<SetupCheck, boolean>>;
  recommendations: { id: string; priority: 1 | 2 | 3; title: string; why: string; action: string; values: Record<string, string | number> }[];
}

const round = (n: number | null | undefined, digits = 2) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(digits)));
const major = (minor: number | null | undefined) => (minor === null || minor === undefined ? null : Math.round(minor) / 100);

export function buildInsight(data: Snapshot, money: (minor: number) => string): Insight {
  const propertyId = data.currentPropertyId;
  const property = data.properties.find((p) => p.id === propertyId);
  const today = data.today;
  const units = data.units.filter((u) => u.propertyId === propertyId && u.active);
  const types = data.inventoryTypes.filter((t) => t.propertyId === propertyId && t.active);
  const safe = <T,>(fn: () => T): T | null => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  const past = safe(() => performance(data, { propertyId, start: addDays(today, -90), end: today }));
  const next30 = safe(() => performance(data, { propertyId, start: today, end: addDays(today, 30) }));
  const next90 = safe(() => performance(data, { propertyId, start: today, end: addDays(today, 90) }));

  // Friday and Saturday nights against Sunday–Thursday, last 90 days.
  let weekend = [0, 0];
  let weekday = [0, 0];
  for (const d of past?.days ?? []) {
    const day = new Date(`${d.date}T12:00:00Z`).getUTCDay();
    const free = Math.max(0, d.capacity - d.blocked);
    if (day === 5 || day === 6) weekend = [weekend[0] + d.occupied, weekend[1] + free];
    else weekday = [weekday[0] + d.occupied, weekday[1] + free];
  }

  const recent = data.reservations.filter((r) => r.propertyId === propertyId && r.createdAt >= addDays(today, -180) && r.status !== "cancelled");
  const bySource = new Map<string, number>();
  for (const r of recent) {
    const source = (INSIGHT_SOURCES as readonly string[]).includes(r.source) ? r.source : "other";
    bySource.set(source, (bySource.get(source) ?? 0) + 1);
  }
  const channels = [...bySource]
    .map(([source, count]) => ({ source, share: round(count / recent.length) ?? 0 }))
    .sort((a, b) => b.share - a.share)
    .slice(0, 6);

  const plan = data.ratePlans.find((p) => p.propertyId === propertyId && p.active);
  const ahead = (d: string) => d >= today && d < addDays(today, 60);
  const rateDays = data.rateDays.filter((r) => r.propertyId === propertyId && ahead(r.date));
  const channelsHere = data.channels.filter((c) => c.propertyId === propertyId);
  const guestIds = new Set(data.reservations.filter((r) => r.propertyId === propertyId).map((r) => r.guestId));
  const guests = data.guests.filter((g) => guestIds.has(g.id));

  const setup: Insight["setup"] = {
    property_details: Boolean(property?.name && property.city && property.address && property.checkIn && property.checkOut),
    policy: Boolean(property?.policy?.trim()),
    units: units.length > 0,
    base_rates: types.length > 0 && Boolean(plan) && types.every((t) => t.baseRateMinor > 0),
    custom_prices: rateDays.some((r) => r.amountMinor > 0),
    min_stay: rateDays.some((r) => r.minStay > 1),
    calendars: channelsHere.some((c) => c.status === "connected"),
    templates: data.messageTemplates.some((t) => t.propertyId === propertyId),
    team: data.memberships.filter((m) => m.organizationId === data.currentOrganizationId && m.status === "active").length > 1,
  };
  if (channelsHere.length) setup.calendar_errors = !channelsHere.some((c) => c.status === "error");
  if (guests.length >= 5) setup.guest_emails = guests.filter((g) => /@/.test(g.email ?? "")).length / guests.length >= 0.6;
  setup.booking_page = Boolean(property?.websiteLinked);
  setup.guest_mail = data.messageTemplates.some((t) => t.propertyId === propertyId && t.autoSend);
  setup.market_data = data.marketObservations.some((o) => o.propertyId === propertyId && o.observedOn >= addDays(today, -60));

  const report = safe(() => runAdvisor(data, money));
  const recommendations = (report?.recommendations ?? []).slice(0, 6).map((r) => ({
    id: r.id,
    priority: r.priority,
    title: r.title,
    why: r.why,
    action: r.action,
    values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, typeof v === "number" ? round(v) ?? 0 : String(v).slice(0, 40)])),
  }));

  return {
    concept: property?.concept ?? "other",
    currency: property?.currency ?? "MXN",
    properties: data.properties.length,
    units: units.length,
    metrics: {
      occupancy90: round(past?.sellableOccupancy ?? past?.occupancy),
      booked30: round(next30?.occupancy),
      booked90: round(next90?.occupancy),
      adr90: major(past?.adrMinor),
      revpar90: major(past?.revparMinor),
      stayNights: round(past?.averageStayNights, 1),
      leadDays: round(past?.averageLeadDays, 0),
      directShare: round(past?.directShare),
      cancellationRate: round(past?.cancellationRate),
      bookings90: past?.bookings ?? 0,
      weekendOccupancy: weekend[1] ? round(weekend[0] / weekend[1]) : null,
      weekdayOccupancy: weekday[1] ? round(weekday[0] / weekday[1]) : null,
    },
    channels,
    setup,
    recommendations,
  };
}
