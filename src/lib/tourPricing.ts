/**
 * Group pricing shared by every ATV tour (edited in CALA → ATV Tours):
 * `basePrice` covers the first `basePeople` people and each additional person
 * adds `extraPrice`. Without it (migration pending or switched off) each tour
 * keeps its own price per person. Amounts in MXN.
 */
export type TourPricing = {
  enabled: boolean;
  basePrice: number;
  basePeople: number;
  extraPrice: number;
  /** Optional extra line shown in the "Pricing" box of /tours. */
  note: { es: string; en: string };
};

export const activePricing = (pricing: TourPricing | null | undefined) => (pricing?.enabled ? pricing : null);

/** Total price of one tour for `people` people, in MXN (rounded to cents). */
export function tourTotal(pricing: TourPricing | null | undefined, perPax: number, people: number): number {
  const p = activePricing(pricing);
  const n = Math.max(0, Math.floor(people));
  const total = p ? (n > 0 ? p.basePrice + Math.max(0, n - p.basePeople) * p.extraPrice : 0) : n * (perPax || 0);
  return Math.round(total * 100) / 100;
}

/** Lines of the "Pricing" box, e.g. "$1,000 MXN for the first 2 people". */
export function pricingLines(pricing: TourPricing | null | undefined, lang: 'es' | 'en', money: (n: number) => string): string[] {
  const p = activePricing(pricing);
  if (!p) return [];
  const en = lang === 'en';
  const people = (n: number) => (en ? (n === 1 ? '1 person' : `${n} people`) : n === 1 ? '1 persona' : `${n} personas`);
  const lines = [
    en ? `${money(p.basePrice)} for the first ${people(p.basePeople)}` : `${money(p.basePrice)} por las primeras ${people(p.basePeople)}`,
  ];
  if (p.basePeople === 1) lines[0] = en ? `${money(p.basePrice)} for 1 person` : `${money(p.basePrice)} por 1 persona`;
  if (p.extraPrice > 0) lines.push(en ? `+ ${money(p.extraPrice)} for each additional person` : `+ ${money(p.extraPrice)} por cada persona adicional`);
  const note = (en ? p.note.en : p.note.es).trim();
  if (note) lines.push(note);
  return lines;
}
