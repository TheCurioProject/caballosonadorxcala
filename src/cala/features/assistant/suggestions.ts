
/**
 * What the assistant offers to answer, by the screen the person is on, so the
 * first question is one tap away.
 */
type Pair = [es: string, en: string];
const bySection: Record<string, Pair[]> = {
  inicio: [
    ["¿Qué significan los números de Inicio?", "What do the numbers on Home mean?"],
    ["¿Cómo veo quién llega y quién sale hoy?", "How do I see who arrives and leaves today?"],
    ["¿Cómo creo una reserva rápida?", "How do I create a quick reservation?"],
  ],
  calendario: [
    ["¿Cómo muevo una reserva a otra habitación?", "How do I move a reservation to another room?"],
    ["¿Cómo bloqueo una habitación unos días?", "How do I block a room for a few days?"],
    ["¿Qué significan los colores del calendario?", "What do the calendar colours mean?"],
  ],
  reservas: [
    ["¿Cómo registro un pago o un anticipo?", "How do I record a payment or a deposit?"],
    ["¿Cómo cancelo una reserva o marco un no show?", "How do I cancel a reservation or mark a no-show?"],
    ["¿Cómo hago el check-in de un huésped?", "How do I check a guest in?"],
  ],
  inbox: [
    ["¿Cómo conecto los mensajes de Airbnb y Booking?", "How do I connect Airbnb and Booking messages?"],
    ["¿Cómo respondo con una plantilla?", "How do I reply with a template?"],
    ["¿Por qué no me llegan mensajes nuevos?", "Why am I not getting new messages?"],
  ],
  huespedes: [
    ["¿Cómo busco a un huésped que ya vino antes?", "How do I find a guest who stayed before?"],
    ["¿Cómo uno dos fichas del mismo huésped?", "How do I merge two records of the same guest?"],
    ["¿Qué datos del huésped puedo guardar?", "What guest details can I keep?"],
  ],
  inventario: [
    ["¿Cómo agrego una habitación nueva?", "How do I add a new room?"],
    ["¿Cuál es la diferencia entre tipo y unidad?", "What's the difference between a type and a unit?"],
    ["¿Cómo vendo por cama en un hostal?", "How do I sell by bed in a hostel?"],
  ],
  tarifas: [
    ["¿Cómo subo el precio de los fines de semana?", "How do I raise weekend prices?"],
    ["¿Cómo pongo una estancia mínima?", "How do I set a minimum stay?"],
    ["¿Cómo cambio precios de varias noches a la vez?", "How do I change prices for many nights at once?"],
  ],
  precios: [
    ["¿Cómo decide CALA qué precio sugerirme?", "How does CALA decide which price to suggest?"],
    ["¿Cómo pongo un precio mínimo y uno máximo?", "How do I set a minimum and a maximum price?"],
    ["¿Qué es el pronóstico de ocupación?", "What is the occupancy forecast?"],
  ],
  canales: [
    ["¿Cómo conecto mi calendario de Airbnb?", "How do I connect my Airbnb calendar?"],
    ["¿Cada cuánto se actualizan los calendarios?", "How often are calendars updated?"],
    ["Un calendario dice error, ¿qué hago?", "A calendar shows an error, what do I do?"],
  ],
  limpieza: [
    ["¿Cómo asigno las limpiezas del día?", "How do I assign today's cleanings?"],
    ["¿Cómo marca mi equipo una habitación como limpia?", "How does my team mark a room as clean?"],
    ["¿Puede el equipo de limpieza usarlo en el celular?", "Can the housekeeping team use it on their phone?"],
  ],
  mantenimiento: [
    ["¿Cómo reporto una falla en una habitación?", "How do I report a fault in a room?"],
    ["¿Cómo bloqueo una habitación mientras la arreglan?", "How do I block a room while it's being fixed?"],
    ["¿Cómo veo las tareas pendientes?", "How do I see pending tasks?"],
  ],
  finanzas: [
    ["¿Cómo veo cuánto cobré este mes?", "How do I see what I collected this month?"],
    ["¿Cómo registro un gasto?", "How do I record an expense?"],
    ["¿Cómo exporto un reporte?", "How do I export a report?"],
  ],
  plantillas: [
    ["¿Cómo creo una plantilla de bienvenida?", "How do I create a welcome template?"],
    ["¿Qué datos puedo insertar en una plantilla?", "What details can I insert in a template?"],
    ["¿Cómo envío correos automáticos al huésped?", "How do I send automatic e-mails to guests?"],
  ],
  mercado: [
    ["¿Cómo cargo datos del mercado?", "How do I load market data?"],
    ["¿Qué me recomienda el agente de mercado?", "What does the market agent recommend?"],
    ["¿Qué es la tarifa promedio (ADR)?", "What is the average rate (ADR)?"],
  ],
  automatizaciones: [
    ["¿Qué puedo automatizar en CALA?", "What can I automate in CALA?"],
    ["¿Cómo creo una tarea automática al salir un huésped?", "How do I create a task when a guest checks out?"],
    ["¿Cómo apago una automatización?", "How do I switch off an automation?"],
  ],
  actividad: [
    ["¿Qué muestra el Activity Center?", "What does the Activity Center show?"],
    ["¿Cómo veo quién cambió una reserva?", "How do I see who changed a reservation?"],
    ["¿Qué hago si un proceso falló?", "What do I do if a process failed?"],
  ],
  equipo: [
    ["¿Cómo invito a alguien de mi equipo?", "How do I invite someone to my team?"],
    ["¿Qué puede hacer cada rol?", "What can each role do?"],
    ["¿Cómo limito a alguien a una sola propiedad?", "How do I limit someone to one property?"],
  ],
  cuenta: [
    ["¿Cómo cambio mi correo o contraseña?", "How do I change my e-mail or password?"],
    ["¿Quién puede ver los datos de mi hotel?", "Who can see my hotel's data?"],
    ["¿Cómo elimino mi cuenta?", "How do I delete my account?"],
  ],
  ajustes: [
    ["¿Cómo cambio el idioma a inglés?", "How do I switch the language to Spanish?"],
    ["¿Cómo cambio la apariencia o el tamaño del texto?", "How do I change the look or the text size?"],
    ["¿Cómo instalo CALA como app en el celular?", "How do I install CALA as an app on my phone?"],
  ],
  onboarding: [
    ["¿Qué necesito para dar de alta mi propiedad?", "What do I need to set up my property?"],
    ["¿Puedo guardar y seguir después?", "Can I save and continue later?"],
    ["¿Vendo por habitación o por cama?", "Do I sell by room or by bed?"],
  ],
};
const general: Pair[] = [
  ["¿Cómo muevo una reserva a otra habitación?", "How do I move a reservation to another room?"],
  ["¿Cómo conecto mi calendario de Airbnb?", "How do I connect my Airbnb calendar?"],
  ["¿Cómo invito a alguien de mi equipo?", "How do I invite someone to my team?"],
];

export type Situation = { noProperties: boolean };

/** Three questions for this screen and moment, most urgent first. */
export function suggestionsFor(section: string, locale: "es" | "en", situation: Situation) {
  const i = locale === "es" ? 0 : 1;
  const urgent: Pair[] = [];
  if (situation.noProperties) urgent.push(["¿Cómo doy de alta mi primera propiedad?", "How do I set up my first property?"]);
  const own = bySection[section] ?? general;
  return [...urgent, ...own].slice(0, 3).map((p) => p[i]);
}
