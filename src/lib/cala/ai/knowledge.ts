/**
 * Everything the assistant may know, and nothing more: the public function
 * guide (src/cala/domain/help/guide.ts) and the public answers below, the same
 * the team reads in the panel. No
 * internal names, people, providers or other customers ever enter here: what
 * the model never sees it cannot reveal, however it is tricked.
 *
 * Search is local and costs nothing: words in common, weighted by how rare
 * they are, with the screen the person is on counted a little more.
 */
import { guide, type GuideTopic } from "@/cala/domain/help/guide";
import { fold } from "./guard";

export type Locale = "es" | "en";
export type Doc = { id: string; path: string; title: string; text: string };

/** Public answers that are not one screen of the guide. */
function faq(locale: Locale): Doc[] {
  const es: Doc[] = [
    {
      id: "faq-privacidad",
      path: "ajustes",
      title: "Tus datos y tu privacidad",
      text: "Los datos de CALA son de tu negocio: solo los ve tu equipo, según los permisos de cada persona (Ajustes → Equipo). El asistente no lee tus reservas, huéspedes ni mensajes; solo usa la guía y, si tú lo permites, un resumen de tus números sin nombres de huéspedes.",
    },
    {
      id: "faq-asistente",
      path: "ajustes",
      title: "Sobre este asistente",
      text: "El asistente responde dudas sobre cómo usar CALA con la guía de funciones y da recomendaciones con tus números si le das permiso. Tiene un número de preguntas al día por persona. No puede ver ni cambiar tus reservas, precios ni datos: solo explica cómo hacerlo. El propietario ve su uso y su estado en Sistema · Salud de IA (menú Configuración).",
    },
  ];
  const en: Doc[] = [
    {
      id: "faq-privacidad",
      path: "ajustes",
      title: "Your data and privacy",
      text: "CALA's data belongs to your business: only your team sees it, according to each person's permissions (Settings → Team). The assistant does not read your reservations, guests or messages; it only uses the guide and, if you allow it, a summary of your numbers without guest names.",
    },
    {
      id: "faq-asistente",
      path: "ajustes",
      title: "About this assistant",
      text: "The assistant answers questions about using CALA with the function guide and gives recommendations with your numbers if you allow it. It has a number of questions a day per person. It cannot see or change your reservations, prices or data: it only explains how to do it. The owner sees its use and status in System · AI health (Settings menu).",
    },
  ];
  return locale === "es" ? es : en;
}

function guideDocs(locale: Locale): Doc[] {
  return guide.map((topic: GuideTopic) => {
    const c = topic[locale];
    const steps = c.steps;
    return {
      id: topic.path,
      path: topic.path,
      title: c.title,
      text: [c.summary, ...steps.map((s, i) => `${i + 1}. ${s}`), c.tip ? (locale === "es" ? `Consejo: ${c.tip}` : `Tip: ${c.tip}`) : ""].filter(Boolean).join("\n"),
    };
  });
}

const STOP = new Set(
  (
    "a al algo alguna como con cual cuando de del donde el ella en era es esa ese esta este esto hay la las le lo los mas me mi mis muy no nos o para pero por que se si sin sobre su sus te tengo tu tus un una uno y ya yo puedo hago hacer quiero necesito cala " +
    "the a an and are as at be by can do does for from how i in is it my of on or that the this to what when where which who why with you your me need want"
  ).split(" "),
);
/** Words of a text, folded and roughly stemmed (plural and gender endings off). */
export function terms(text: string) {
  return fold(text)
    .split(/[^a-z0-9ñ]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 5 ? w.replace(/(ciones|cion|mente|ando|iendo|ado|ada|idos|idas|ido|ida|es|s|a|o)$/, "") : w.replace(/s$/, "")));
}

type Index = { docs: Doc[]; words: Set<string>[]; titles: Set<string>[]; idf: Map<string, number> };
const indexes = new Map<Locale, Index>();
function indexFor(locale: Locale): Index {
  const cached = indexes.get(locale);
  if (cached) return cached;
  const docs = [...guideDocs(locale), ...faq(locale)];
  const words = docs.map((d) => new Set(terms(`${d.title} ${d.text}`)));
  const titles = docs.map((d) => new Set(terms(d.title)));
  const df = new Map<string, number>();
  for (const set of words) for (const w of set) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = new Map([...df].map(([w, n]) => [w, Math.log(1 + docs.length / n)]));
  const index = { docs, words, titles, idf };
  indexes.set(locale, index);
  return index;
}

/** The best few documents for a question, asked from screen `path`. */
export function search(question: string, locale: Locale, path = "", max = 3) {
  const index = indexFor(locale);
  const asked = [...new Set(terms(question))];
  const scored = index.docs.map((doc, i) => {
    let score = 0;
    for (const w of asked) {
      if (index.words[i].has(w)) score += index.idf.get(w) ?? 0;
      if (index.titles[i].has(w)) score += 1.5;
    }
    if (score > 0 && path && doc.path === path) score += 1;
    return { doc, score };
  });
  const ranked = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  // Nothing in common: the screen they are on is still the best guess.
  if (!ranked.length && path) {
    const here = index.docs.find((d) => d.path === path);
    return here ? [{ doc: here, score: 0 }] : [];
  }
  return ranked.slice(0, max);
}

export const docById = (id: string, locale: Locale) => indexFor(locale).docs.find((d) => d.id === id) ?? null;
export const guidePaths = new Set(guide.map((t) => t.path));
