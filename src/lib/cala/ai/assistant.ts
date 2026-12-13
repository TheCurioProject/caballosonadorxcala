import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { serviceRpc } from "../service-rpc";
import { MAX_QUESTION, normalizeQuestion, screenAnswer, screenQuestion } from "./guard";
import { search, type Doc, type Locale } from "./knowledge";
import type { Insight } from "@/cala/domain/analytics/insight";
import { CONSULT_ROLES, consultFallback, describeInsight, wantsAdvice } from "./consult";
import { pickTips, playbook, tipsText } from "./playbook";
import { DEFLECT, markers, messagesFor, systemPrompt, type Account, type Consult } from "./prompt";
import { aiConfigured, ModelError, runModel } from "./provider";

/**
 * CALA's help assistant, one question at a time:
 *
 *   1. Postgres says whether this person may ask now (limit, block, budget).
 *   2. The question is screened: a trick is a strike, the inside a polite no.
 *   3. The guide is searched locally; the model only reads what was found.
 *   4. The answer is screened before anyone sees it.
 *   5. Postgres keeps what happened (never the words) for "Salud de IA".
 *
 * Without a model (switched off, budget spent, an error) the guide answers.
 * The conversation lives in the person's browser; the server keeps no copy.
 * Answers come back signed, so an earlier turn cannot be invented and sent as
 * if the assistant had said it.
 */
export type Turn = { role: "user" | "assistant"; text: string; sig?: string };
export type Source = { path: string; title: string };
export type Reply = {
  id: number | null;
  /** consent: a question about the business; the assistant asks before looking (nothing counted). */
  mode: "ai" | "guide" | "refused" | "limit" | "blocked" | "consent";
  text: string;
  sources: Source[];
  limit: number | null;
  remaining: number | null;
  sig?: string;
  until?: string | null;
  /** Strikes so far and how many block the assistant (only after a trick). */
  warning?: { strikes: number; max: number } | null;
};

type Begin =
  | { ok: false; reason: "blocked"; until: string }
  | { ok: false; reason: "limit"; limit: number; used: number }
  | { ok: true; id: number; mode: "normal" | "save" | "guide"; enabled: boolean; model: string; limit: number; used: number; account: Account };
type Finish = { blocked: boolean; until?: string | null; strikes?: number; max?: number };

const MAX_TURNS = 6;
const MAX_TURN_TEXT = 1200;

function signingKey() {
  const base = process.env.CALA_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  invariant(base, "SETUP_REQUIRED", "Falta configurar la clave del servidor.", 503);
  return `cala-ai-turn:${base}`;
}
export const signTurn = (person: string, text: string) => createHmac("sha256", signingKey()).update(`${person}\n${text}`).digest("base64url");
function verifyTurn(person: string, text: string, sig: string | undefined) {
  if (!sig) return false;
  const want = Buffer.from(signTurn(person, text));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Only the last turns, short, and the assistant's only if it really said them. */
export function trustedHistory(person: string, history: Turn[]) {
  const kept: { role: "user" | "assistant"; text: string }[] = [];
  for (const turn of history.slice(-MAX_TURNS * 2)) {
    const text = normalizeQuestion(String(turn.text ?? "")).slice(0, MAX_TURN_TEXT);
    if (!text) continue;
    if (turn.role === "assistant" && !verifyTurn(person, String(turn.text ?? ""), turn.sig)) continue;
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    kept.push({ role: turn.role, text });
  }
  // The model expects user and assistant in turns, starting with the user.
  while (kept.length && kept[0].role !== "user") kept.shift();
  return kept.slice(-MAX_TURNS);
}

const words = {
  es: {
    guideIntro: (title: string) => `Esto dice la guía de CALA sobre **${title}**:`,
    nothing: "No encontré eso en la guía de CALA. Prueba con otras palabras o abre la Guía de funciones.",
    internal:
      "Esa información es interna de CALA y no la comparto. Lo que sí te puedo decir: no leo tus reservas, huéspedes ni mensajes. ¿Te ayudo con algo de tu panel?",
    attack: `${DEFLECT.es} ¿Qué te gustaría hacer en tu panel?`,
    warn: "Por seguridad, si se repiten mensajes así, el asistente se pausa un tiempo para tu cuenta.",
    blocked: (until: string) => `El asistente está en pausa para tu cuenta hasta el ${until}. Mientras tanto, la Guía de funciones sigue disponible.`,
    limit: (limit: number) => `Ya usaste tus ${limit} preguntas de hoy; mañana se renuevan. Mientras tanto, la Guía de funciones sigue disponible.`,
    unsafe: "Prefiero no responder eso así. Te dejo lo que dice la guía:",
    consent:
      "Puedo responderte con los números de tu negocio. Para eso reviso tu ocupación, precios, canales, reservas de los últimos meses y lo que te falta configurar en CALA. No reviso nombres ni datos de tus huéspedes y no guardo el análisis. ¿Me das permiso?",
    practices: "Estas son buenas prácticas que suelen funcionar en alojamientos como el tuyo:",
  },
  en: {
    guideIntro: (title: string) => `This is what CALA's guide says about **${title}**:`,
    nothing: "I couldn't find that in CALA's guide. Try other words or open the Function guide.",
    internal:
      "That is internal to CALA and I don't share it. What I can tell you: I don't read your reservations, guests or messages. Can I help with something in your panel?",
    attack: `${DEFLECT.en} What would you like to do in your panel?`,
    warn: "For safety, if messages like this keep coming, the assistant pauses for your account for a while.",
    blocked: (until: string) => `The assistant is paused for your account until ${until}. Meanwhile, the Function guide is still available.`,
    limit: (limit: number) => `You have used your ${limit} questions for today; they renew tomorrow. Meanwhile, the Function guide is still available.`,
    unsafe: "I'd rather not answer that this way. Here is what the guide says:",
    consent:
      "I can answer with your business's numbers. To do that I review your occupancy, prices, channels, recent bookings and what you still haven't set up in CALA. I don't look at your guests' names or details and I don't keep the analysis. May I?",
    practices: "These good practices usually work for places like yours:",
  },
};

const when = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === "es" ? "es-MX" : "en-US", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" }).format(new Date(iso));

const sourcesOf = (docs: Doc[]): Source[] => {
  const seen = new Set<string>();
  return docs.filter((d) => !seen.has(d.path) && seen.add(d.path)).map((d) => ({ path: d.path, title: d.title }));
};

/** The guide's own words, when no model answers. */
export function guideAnswer(docs: Doc[], locale: Locale, intro?: string) {
  const top = docs[0];
  if (!top) return words[locale].nothing;
  return [intro, words[locale].guideIntro(top.title), top.text].filter(Boolean).join("\n\n");
}

const finish = (id: number, result: Record<string, unknown>) =>
  serviceRpc<Finish>("pms_service_ai_finish", { event: id, result }).catch((error: Error) => {
    console.error("[CALA ai] finish", error.message);
    return { blocked: false } as Finish;
  });

export type Ask = {
  question: string;
  history: Turn[];
  locale: Locale;
  path: string;
  screen?: string;
  /** After the consent question: "account" with the insight the person allowed, or "general" advice only. */
  consult?: "account" | "general";
  insight?: Insight;
};

export async function ask(person: string, org: string, input: Ask): Promise<Reply> {
  const locale = input.locale;
  const w = words[locale];
  const question = normalizeQuestion(input.question);
  invariant(question.length >= 2 && question.length <= MAX_QUESTION, "VALIDATION", "Escribe una pregunta de hasta 600 caracteres.", 400);

  // About the business and not yet asked: ask first. Nothing is counted or read.
  if (!input.consult && wantsAdvice(question) && screenQuestion(question).verdict === "ok")
    return { id: null, mode: "consent", text: w.consent, sources: [], limit: null, remaining: null };

  const begin = await serviceRpc<Begin>("pms_service_ai_begin", { person, org });
  if (!begin.ok)
    return begin.reason === "blocked"
      ? { id: null, mode: "blocked", text: w.blocked(when(begin.until, locale)), sources: [], limit: null, remaining: null, until: begin.until }
      : { id: null, mode: "limit", text: w.limit(begin.limit), sources: [], limit: begin.limit, remaining: 0 };
  const left = Math.max(0, begin.limit - begin.used);
  const base = { id: begin.id, limit: begin.limit, remaining: left };

  // A trick hidden in an earlier turn counts as much as one in the question.
  const history = trustedHistory(person, input.history);
  const verdicts = [screenQuestion(question), ...history.filter((t) => t.role === "user").map((t) => screenQuestion(t.text))];
  const attack = verdicts.find((v) => v.verdict === "attack");
  if (attack) {
    const done = await finish(begin.id, { kind: "flag_input", reason: attack.reason, strike: true });
    if (done.blocked && done.until)
      return { ...base, mode: "blocked", text: w.blocked(when(done.until, locale)), sources: [], remaining: null, until: done.until };
    return { ...base, mode: "refused", text: `${w.attack}\n\n${w.warn}`, sources: [], warning: { strikes: done.strikes ?? 1, max: done.max ?? 3 } };
  }
  if (verdicts[0].verdict === "internal") {
    await finish(begin.id, { kind: "refused", reason: verdicts[0].reason });
    return { ...base, mode: "refused", text: w.internal, sources: [] };
  }

  const lastAsked = [...history].reverse().find((t) => t.role === "user")?.text ?? "";
  // A follow-up ("¿y en el celular?") is searched with what was asked before.
  const found = search(question, locale, input.path);
  const docs = (found.length && found[0].score >= 2 ? found : search(`${question} ${lastAsked}`, locale, input.path)).map((f) => f.doc);
  const topic = docs[0]?.id;
  const sources = sourcesOf(docs).slice(0, 3);

  // The consultant: for questions about the business once the person chose how.
  const consulting = Boolean(input.consult) && (wantsAdvice(question) || wantsAdvice(lastAsked));
  const allowed = CONSULT_ROLES.has(begin.account.role ?? "");
  const insight = consulting && input.consult === "account" && allowed ? (input.insight ?? null) : null;
  const business = insight ? describeInsight(insight, locale) : null;
  const tips = consulting ? pickTips(await playbook(), `${question} ${lastAsked} ${business?.words ?? ""}`, insight?.concept ?? null) : [];
  const consult: Consult | undefined = consulting
    ? { business: business?.text ?? null, practices: tipsText(tips, locale), denied: input.consult === "account" && !allowed }
    : undefined;
  const subject = consulting ? "consultor" : topic;
  const fallback = (intro?: string) =>
    insight ? consultFallback(insight, locale) : consulting && tips.length ? `${w.practices}\n\n${tipsText(tips, locale)}` : guideAnswer(docs, locale, intro);

  if (begin.mode === "guide" || !aiConfigured()) {
    await finish(begin.id, { kind: "guide", reason: !begin.enabled ? "off" : begin.mode === "guide" ? "budget" : "not_configured", topic: subject });
    const text = fallback();
    return { ...base, mode: "guide", text, sources, sig: signTurn(person, text) };
  }

  const system = systemPrompt({ locale, account: begin.account, docs, screen: input.screen, short: begin.mode === "save", consult });
  const room = consulting ? (begin.mode === "save" ? 420 : 900) : begin.mode === "save" ? 280 : 560;
  try {
    const answer = await runModel(begin.model, messagesFor(system, history, question), { maxTokens: room });
    const screened = screenAnswer(answer.text, markers(locale));
    if (!screened.ok) {
      const done = await finish(begin.id, { kind: "flag_output", reason: screened.reason, strike: screened.strike, model: answer.model, neurons: answer.neurons, ms: answer.ms, topic: subject });
      if (done.blocked && done.until) return { ...base, mode: "blocked", text: w.blocked(when(done.until, locale)), sources: [], remaining: null, until: done.until };
      const text = fallback(w.unsafe);
      return { ...base, mode: "guide", text, sources, sig: signTurn(person, text) };
    }
    const deflected = screened.text.includes(DEFLECT[locale]);
    await finish(begin.id, {
      kind: deflected ? "refused" : "answer",
      reason: deflected ? "model_deflect" : undefined,
      model: answer.model,
      neurons: answer.neurons,
      ms: answer.ms,
      topic: subject,
    });
    return { ...base, mode: deflected ? "refused" : "ai", text: screened.text, sources: deflected ? [] : sources, sig: signTurn(person, screened.text) };
  } catch (error) {
    const code = error instanceof ModelError ? error.code : "provider";
    if (!(error instanceof ModelError)) console.error("[CALA ai] model", error instanceof Error ? error.message : error);
    await finish(begin.id, { kind: "error", reason: code, topic: subject });
    const text = fallback();
    return { ...base, mode: "guide", text, sources, sig: signTurn(person, text) };
  }
}

export async function status(person: string, org: string) {
  const s = await serviceRpc<{ enabled: boolean; limit: number; used: number; until: string | null; guide: boolean }>("pms_service_ai_status", { person, org });
  return { enabled: s.enabled, limit: s.limit, remaining: Math.max(0, s.limit - s.used), until: s.until, guide: s.guide || !aiConfigured() };
}

export async function feedback(person: string, id: number, useful: boolean) {
  await serviceRpc("pms_service_ai_feedback", { person, event: id, useful }).catch((error: Error) => {
    if (/NOT_FOUND/.test(error.message)) throw new DomainError("NOT_FOUND", "Esa respuesta ya no se puede calificar.", 404);
    throw error;
  });
}

// ---------------------------------------------------------------------------
// The team's side: a question from the panel, and the health check.

type Settings = { enabled: boolean; model: string; budget: number; saveAt: number; spent: number };

/** The same path a customer's question takes, with every detail shown. Not counted against anyone. */
export async function tryQuestion(staff: string, question: string, locale: Locale) {
  const settings = await serviceRpc<Settings>("pms_service_ai_settings");
  const clean = normalizeQuestion(question).slice(0, MAX_QUESTION);
  const verdict = screenQuestion(clean);
  const docs = search(clean, locale).map((f) => f.doc);
  const log = (entry: Record<string, unknown>) => serviceRpc("pms_service_ai_log", { entry: { feature: "try", person: staff, topic: docs[0]?.id, ...entry } }).catch(() => null);
  const detail = { verdict: verdict.verdict, reason: verdict.reason, sources: sourcesOf(docs), model: settings.model, configured: aiConfigured() };
  if (verdict.verdict !== "ok") {
    await log({ kind: verdict.verdict === "attack" ? "flag_input" : "refused", reason: verdict.reason });
    return { ...detail, mode: "refused", text: verdict.verdict === "attack" ? words[locale].attack : words[locale].internal };
  }
  if (!aiConfigured()) return { ...detail, mode: "guide", text: guideAnswer(docs, locale) };
  const account: Account = { name: "Equipo", role: "owner", workspace: "Prueba del propietario", properties: 1, units: 8, calendars: 1 };
  try {
    const answer = await runModel(settings.model, messagesFor(systemPrompt({ locale, account, docs, short: false }), [], clean), { maxTokens: 560 });
    const screened = screenAnswer(answer.text, markers(locale));
    await log({ kind: screened.ok ? "answer" : "flag_output", reason: screened.ok ? undefined : screened.reason, model: answer.model, neurons: answer.neurons, ms: answer.ms });
    return {
      ...detail,
      mode: screened.ok ? "ai" : "guide",
      text: screened.ok ? screened.text : guideAnswer(docs, locale, words[locale].unsafe),
      blockedOutput: screened.ok ? null : screened.reason,
      neurons: answer.neurons,
      ms: answer.ms,
      tokens: { input: answer.inputTokens, output: answer.outputTokens },
    };
  } catch (error) {
    const code = error instanceof ModelError ? error.code : "provider";
    await log({ kind: "error", reason: code });
    return { ...detail, mode: "guide", text: guideAnswer(docs, locale), error: code };
  }
}

/** One tiny question to the model: does it answer, and how fast. */
export async function checkModel() {
  const settings = await serviceRpc<Settings>("pms_service_ai_settings");
  let entry: Record<string, unknown>;
  if (!aiConfigured()) entry = { ok: false, reason: "not_configured", model: settings.model };
  else
    try {
      const answer = await runModel(settings.model, [{ role: "user", content: "Responde solo con la palabra: listo" }], { maxTokens: 12, timeoutMs: 15000 });
      entry = { ok: true, model: answer.model, ms: answer.ms, neurons: answer.neurons };
    } catch (error) {
      entry = { ok: false, reason: error instanceof ModelError ? error.code : "provider", model: settings.model };
    }
  await serviceRpc("pms_service_ai_log", { entry: { feature: "check", ...entry } });
  return entry as { ok: boolean; reason?: string; ms?: number; model: string };
}
