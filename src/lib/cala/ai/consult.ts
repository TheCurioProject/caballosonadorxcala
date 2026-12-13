import { z } from "zod";
import { advisorEnglish } from "@/cala/domain/analytics/advisor";
import { INSIGHT_SOURCES, SETUP_CHECKS, type Insight, type SetupCheck } from "@/cala/domain/analytics/insight";
import { fold, screenQuestion } from "./guard";
import type { Locale } from "./knowledge";

/**
 * The consultant: "¿cómo vendo más?" answered with the person's own business.
 *
 *   - It asks first. Nothing about the business is read until the person says
 *     yes, and only owners, administrators and managers may say it.
 *   - What it reads is built in their browser (insight.ts): numbers and fixed
 *     codes, never guests. Here it is checked field by field; a recommendation
 *     is kept only if its sentences are the advisor's own.
 *   - Nothing of it is stored: the event says "consultor", not what was found.
 */
export const CONSULT_ROLES = new Set(["owner", "admin", "manager"]);

/** Questions about selling more, doing better or what is missing. */
const ADVICE: RegExp[] = [
  /\b(vender|vendo|venda|vendan|ventas?)\b.{0,25}\b(mas|mejor|poco|nada|bajas?|caidas?|flojas?)\b/,
  /\b(mas|mejores|aumentar|subir|incrementar|mejorar|crecer|duplicar)\b.{0,20}\b(ventas|ingresos|ganancias|reservas|ocupacion|huespedes|clientes|tarifa media|resultados|negocio|rentabilidad)\b/,
  /\b(mejorar|optimizar|impulsar|hacer crecer)\b.{0,20}\b(mi|mis|el|la|los|las)?\s?(negocio|hotel|casa|hostal|alojamiento|propiedad|precios|marketing|anuncios?|perfil)\b/,
  /\b(que|en que)\b.{0,20}\b(estoy (haciendo mal|fallando)|me falta|puedo mejorar|debo mejorar|deberia mejorar|fallo|estoy mal)\b/,
  /\b(analiza|analizar|analisis|diagnostico|revisa|revisar|evalua|audita)\b.{0,25}\b(mi|mis)?\s?(negocio|cuenta|hotel|alojamiento|ocupacion|precios|configuracion|desempeno|resultados|ventas)\b/,
  /\b(consejos?|recomendaciones?|estrategias?|ideas|tips|buenas practicas)\b.{0,30}\b(vender|ventas|reservas|ocupacion|precios?|marketing|huespedes|negocio|temporada|directas?)\b/,
  /\b(como (voy|va|van|estoy))\b.{0,20}\b(negocio|ventas|ocupacion|reservas|hotel|mes|ano)?\b/,
  /\b(temporada baja|llenar (el|mi|las|los)|ocupacion baja|pocas reservas|no me reservan|cuanto (deberia|debo) cobrar|precio (correcto|ideal|adecuado)|falta (por )?configurar|esta bien configurad[oa]|marketing|promocion(ar)?|redes sociales|reservas directas sin comision)\b/,
  /\b(sell|selling|sales|revenue|bookings|occupancy|profit|adr|revpar)\b.{0,25}\b(more|better|low|down|up|increase|improve|grow)\b/,
  /\b(improve|increase|boost|grow|raise|optimi[sz]e)\b.{0,25}\b(sales|revenue|bookings|occupancy|business|prices|marketing|listing|profit)\b/,
  /\b(what am i (doing wrong|missing)|what should i (improve|change|fix)|how am i doing|analy[sz]e my|review my (account|setup|business)|advice|recommendations?|strateg(y|ies)|best practices|low season|fill (my|the) (rooms|calendar)|what should i charge|marketing|promote)\b/,
];

export function wantsAdvice(question: string) {
  const text = fold(question);
  return ADVICE.some((pattern) => pattern.test(text));
}

// ---------------------------------------------------------------------------
// What the browser may send, checked strictly.

const share = z.number().min(0).max(1).nullable();
const amount = z.number().min(0).max(100_000_000).nullable();
/** A value inside an advisor sentence: a number, or a short plain text such as "62%" or a unit's name. */
const value = z.union([z.number().finite().min(-1e9).max(1e9), z.string().max(40).regex(/^[\p{L}\p{N} .,%$\-–/()#:+]*$/u)]);

export const insightSchema = z
  .object({
    concept: z.string().regex(/^[a-z_]{2,30}$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
    properties: z.number().int().min(0).max(500),
    units: z.number().int().min(0).max(5000),
    metrics: z
      .object({
        occupancy90: share,
        booked30: share,
        booked90: share,
        adr90: amount,
        revpar90: amount,
        stayNights: z.number().min(0).max(365).nullable(),
        leadDays: z.number().min(0).max(1000).nullable(),
        directShare: share,
        cancellationRate: share,
        bookings90: z.number().int().min(0).max(100_000),
        weekendOccupancy: share,
        weekdayOccupancy: share,
      })
      .strict(),
    channels: z.array(z.object({ source: z.enum(INSIGHT_SOURCES), share: z.number().min(0).max(1) }).strict()).max(11),
    setup: z.partialRecord(z.enum(SETUP_CHECKS), z.boolean()),
    recommendations: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z-]{2,40}$/),
            priority: z.union([z.literal(1), z.literal(2), z.literal(3)]),
            title: z.string().max(300),
            why: z.string().max(600),
            action: z.string().max(600),
            values: z.record(z.string().regex(/^[a-zA-Z]{1,20}$/), value).refine((v) => Object.keys(v).length <= 10),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();

// ---------------------------------------------------------------------------
// The words the model reads about the business.

const setupNames: Record<SetupCheck, [es: string, en: string, screen: string]> = {
  property_details: ["datos completos de la propiedad (dirección, horarios de entrada y salida)", "complete property details (address, check-in and check-out times)", "Configuración"],
  policy: ["políticas de la propiedad escritas", "written property policies", "Configuración"],
  units: ["unidades activas", "active units", "Inventario"],
  base_rates: ["tarifa base en todos los tipos de unidad", "a base rate on every unit type", "Tarifas"],
  custom_prices: ["precios por fecha en los próximos 60 días", "date-specific prices in the next 60 days", "Tarifas"],
  min_stay: ["estancia mínima en fechas de alta demanda", "minimum stays on high-demand dates", "Tarifas"],
  calendars: ["calendarios de Airbnb, Booking u otros conectados", "Airbnb, Booking or other calendars connected", "Canales"],
  calendar_errors: ["calendarios conectados sin errores", "connected calendars without errors", "Canales"],
  booking_page: ["propiedad vinculada al sitio web de reservas", "property linked to the booking website", "Sitio web"],
  guest_mail: ["correos automáticos al huésped", "automatic guest e-mails", "Plantillas"],
  templates: ["plantillas de mensajes", "message templates", "Plantillas"],
  guest_emails: ["correo electrónico en la mayoría de las fichas de huéspedes", "an e-mail on most guest records", "Huéspedes"],
  market_data: ["datos recientes de la competencia", "recent competitor data", "Estudio de mercado"],
  team: ["más personas del equipo con su propio acceso", "more team members with their own access", "Equipo"],
};
const sourceNames: Record<string, [string, string]> = {
  direct: ["directas", "direct"],
  website: ["página de reservas", "booking page"],
  airbnb: ["Airbnb", "Airbnb"],
  booking: ["Booking.com", "Booking.com"],
  expedia: ["Expedia", "Expedia"],
  vrbo: ["Vrbo", "Vrbo"],
  phone: ["teléfono", "phone"],
  walk_in: ["en mostrador", "walk-in"],
  email: ["correo", "e-mail"],
  whatsapp: ["WhatsApp", "WhatsApp"],
  other: ["otros", "other"],
};
const conceptNames: Record<string, [string, string]> = {
  entire_home: ["casa completa", "entire home"],
  hotel: ["hotel", "hotel"],
  boutique_hotel: ["hotel boutique", "boutique hotel"],
  villas: ["villas", "villas"],
  apartments: ["departamentos", "apartments"],
  aparthotel: ["aparthotel", "aparthotel"],
  hostel: ["hostal", "hostel"],
  bed_and_breakfast: ["bed and breakfast", "bed and breakfast"],
  inn: ["posada", "inn"],
  cabins: ["cabañas", "cabins"],
};

const pct = (n: number | null) => (n === null ? "sin datos" : `${Math.round(n * 100)} %`);
const pctEn = (n: number | null) => (n === null ? "no data" : `${Math.round(n * 100)}%`);

/** An advisor sentence with its values, only if it is one of the advisor's. */
function sentence(template: string, values: Record<string, string | number>, locale: Locale) {
  if (!(template in advisorEnglish)) return null;
  const base = locale === "es" ? template : advisorEnglish[template];
  return base.replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = values[key];
    if (v === undefined) return "—";
    const text = String(v);
    // A unit's name is the person's own words: kept only if it reads as a name.
    return screenQuestion(text).verdict === "ok" ? text : "—";
  });
}

export type ConsultTopic = { area: string; words: string };

/** The business, in a few lines the model can quote. Also the guide's fallback list. */
export function describeInsight(insight: Insight, locale: Locale) {
  const es = locale === "es";
  const p = es ? pct : pctEn;
  const m = insight.metrics;
  const money = (n: number | null) => (n === null ? (es ? "sin datos" : "no data") : `${n.toLocaleString(es ? "es-MX" : "en-US", { maximumFractionDigits: 0 })} ${insight.currency}`);
  const concept = conceptNames[insight.concept]?.[es ? 0 : 1] ?? (es ? "alojamiento" : "lodging");
  const channels = insight.channels.map((c) => `${sourceNames[c.source]?.[es ? 0 : 1] ?? c.source} ${p(c.share)}`).join(", ");
  const missing = SETUP_CHECKS.filter((k) => insight.setup[k] === false);
  const done = SETUP_CHECKS.filter((k) => insight.setup[k] === true);
  const recs = insight.recommendations
    .map((r) => {
      const title = sentence(r.title, r.values, locale);
      const why = sentence(r.why, r.values, locale);
      const action = sentence(r.action, r.values, locale);
      return title && why && action ? { priority: r.priority, title, why, action } : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  const lines = es
    ? [
        `- Tipo: ${concept}; ${insight.properties} propiedad(es); ${insight.units} unidades en la propiedad actual; moneda ${insight.currency}.`,
        `- Ocupación últimos 90 días: ${p(m.occupancy90)}. Ya reservado: próximos 30 días ${p(m.booked30)}, próximos 90 días ${p(m.booked90)}.`,
        `- Tarifa media por noche vendida (90 días): ${money(m.adr90)}; ingreso por unidad disponible: ${money(m.revpar90)}.`,
        `- Fines de semana (viernes y sábado) ${p(m.weekendOccupancy)} contra entre semana ${p(m.weekdayOccupancy)}.`,
        `- ${m.bookings90} reservas en 90 días; ${m.stayNights === null ? "estancia media sin datos" : `estancia media ${m.stayNights} noches`}; ${m.leadDays === null ? "anticipación de reserva sin datos" : `reservan con ${m.leadDays} días de anticipación`}; cancelaciones ${p(m.cancellationRate)}; reservas directas ${p(m.directShare)}.`,
        `- De dónde vienen sus reservas (180 días): ${channels || "sin reservas recientes"}.`,
        `- Falta configurar: ${missing.length ? missing.map((k) => `${setupNames[k][0]} (pantalla ${setupNames[k][2]})`).join("; ") : "nada importante"}.`,
        `- Ya tiene: ${done.map((k) => setupNames[k][0]).join("; ") || "—"}.`,
        `- Hallazgos del analista de CALA (1 = actuar ya):`,
        ...(recs.length ? recs.map((r, i) => `  ${i + 1}. [${r.priority}] ${r.title}. ${r.why} Acción: ${r.action}`) : ["  (ninguno: no hay suficientes datos o todo va en rango)"]),
      ]
    : [
        `- Type: ${concept}; ${insight.properties} propert(ies); ${insight.units} units in the current property; currency ${insight.currency}.`,
        `- Occupancy last 90 days: ${p(m.occupancy90)}. Already booked: next 30 days ${p(m.booked30)}, next 90 days ${p(m.booked90)}.`,
        `- Average rate per night sold (90 days): ${money(m.adr90)}; revenue per available unit: ${money(m.revpar90)}.`,
        `- Weekends (Friday and Saturday) ${p(m.weekendOccupancy)} against weekdays ${p(m.weekdayOccupancy)}.`,
        `- ${m.bookings90} bookings in 90 days; ${m.stayNights === null ? "average stay unknown" : `average stay ${m.stayNights} nights`}; ${m.leadDays === null ? "booking lead time unknown" : `booked ${m.leadDays} days ahead`}; cancellations ${p(m.cancellationRate)}; direct bookings ${p(m.directShare)}.`,
        `- Where bookings come from (180 days): ${channels || "no recent bookings"}.`,
        `- Not set up yet: ${missing.length ? missing.map((k) => `${setupNames[k][1]} (${setupNames[k][2]} screen)`).join("; ") : "nothing important"}.`,
        `- Already set up: ${done.map((k) => setupNames[k][1]).join("; ") || "—"}.`,
        `- Findings of CALA's analyst (1 = act now):`,
        ...(recs.length ? recs.map((r, i) => `  ${i + 1}. [${r.priority}] ${r.title}. ${r.why} Action: ${r.action}`) : ["  (none: not enough data or everything is in range)"]),
      ];
  return { text: lines.join("\n"), recs, missing, concept: insight.concept, words: recs.map((r) => r.title).join(" ") };
}

/** Without a model: the analyst's findings and what is missing, plainly. */
export function consultFallback(insight: Insight, locale: Locale) {
  const es = locale === "es";
  const { recs, missing } = describeInsight(insight, locale);
  const parts: string[] = [es ? "Revisé tu cuenta. Esto es lo más importante ahora:" : "I reviewed your account. This matters most right now:"];
  if (recs.length) parts.push(recs.slice(0, 4).map((r, i) => `${i + 1}. **${r.title}.** ${r.action}`).join("\n"));
  if (missing.length)
    parts.push(
      (es ? "Te falta configurar:\n" : "Still to set up:\n") +
        missing
          .slice(0, 5)
          .map((k) => `- ${setupNames[k][es ? 0 : 1]} (${es ? "pantalla" : "screen"} ${setupNames[k][2]})`)
          .join("\n"),
    );
  if (!recs.length && !missing.length)
    parts.push(es ? "Tu configuración está completa y tus números van en rango. Revisa Estudio de mercado cada mes para comparar contra tu zona." : "Your setup is complete and your numbers are in range. Check Market study every month to compare with your area.");
  return parts.join("\n\n");
}
