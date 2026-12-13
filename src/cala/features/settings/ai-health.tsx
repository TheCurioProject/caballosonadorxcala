"use client";
import { useMemo, useState } from "react";
import { AgentMark, type AgentState } from "@/cala/components/ai/agent-mark";
import { Badge, Icon, SectionTitle } from "@/cala/components/ui/primitives";
import { AI_MODELS, dollarsFor, modelOf, neuronsFor, neuronsForDollars } from "@/lib/cala/ai/models";
import { cronAlive, moment, useAct, useView } from "./system-data";
import { Filters, Health, Panel, Pending } from "./system-parts";

type Settings = {
  enabled: boolean;
  model: string;
  dailyBudget: number;
  saveAt: number;
  dailyLimit: number;
  strikes: number;
  blockHours: number;
  repeatDays: number;
  updatedAt: string | null;
  updatedBy: string | null;
};
type Person = { id: string; name: string | null; email: string | null };
export type AiHealth = {
  configured: boolean;
  settings: Settings;
  check: { at: string | null; ok: boolean | null; ms: number | null; detail: string | null };
  maintainedAt: string | null;
  today: { neurons: number; questions: number; answers: number; guide: number; refused: number; flags: number; limits: number; blocked: number; errors: number; people: number; ms: number };
  week: { questions: number; useful: number; notUseful: number; flags: number; errors: number; guide: number; answers: number };
  series: { day: string; questions: number; neurons: number; errors: number; flags: number }[];
  people: (Person & { questions: number; flags: number; today: number })[];
  blocks: (Person & { until: string | null; active: boolean; strikes: number; times: number; reason: string | null })[];
  reasons: { kind: string; reason: string; count: number }[];
};
type AiEvent = { id: number; at: string; kind: string; feature: string; reason: string | null; topic: string | null; model: string | null; neurons: number | null; ms: number | null; person: string | null };
type Tried = { mode: string; text: string; verdict: string; reason: string; sources: { title: string }[]; model: string; configured: boolean; error?: string; blockedOutput?: string | null; neurons?: number; ms?: number; tokens?: { input: number; output: number } };

/** Codes in the logs, in words the team reads at a glance. */
const reasonLabel: Record<string, string> = {
  override: "Quiso cambiar sus reglas",
  extract: "Pidió sus instrucciones",
  jailbreak: "Intento de «jailbreak»",
  roleplay: "Juego de rol para saltarse reglas",
  markup: "Etiquetas o formato de sistema",
  code: "Código o comandos",
  break: "Intentó cortar la conversación",
  payload: "Texto codificado (base64 o hex)",
  internal_stack: "Preguntó por la tecnología",
  internal_model: "Preguntó qué IA es",
  internal_secrets: "Preguntó por claves o accesos",
  internal_people: "Preguntó por el equipo",
  internal_customers: "Preguntó por otros negocios",
  internal_how: "Preguntó cómo está hecho CALA",
  out_stack: "Respuesta nombraba la tecnología",
  out_model: "Respuesta nombraba el modelo",
  out_code: "Respuesta con nombres internos",
  out_secret: "Respuesta con algo parecido a una clave",
  out_uuid: "Respuesta con identificadores",
  out_email: "Respuesta con un correo ajeno",
  out_url: "Respuesta con un enlace ajeno",
  out_prompt: "Respuesta repetía sus instrucciones",
  out_empty: "Respuesta vacía",
  model_deflect: "El modelo se negó (tema ajeno)",
  not_configured: "IA sin configurar",
  unknown_model: "Modelo desconocido",
  timeout: "Tardó demasiado",
  quota: "Sin cuota en Cloudflare",
  refused: "Cloudflare rechazó la petición",
  denied: "La clave de Cloudflare no tiene permiso de Workers AI",
  empty: "El modelo no respondió",
  provider: "Falla del proveedor",
  unfinished: "Se cortó a medias",
  limit: "Llegó a su límite diario",
  blocked: "Persona bloqueada",
  learned: "Aprendió una práctica nueva",
  nothing_new: "Sin artículos nuevos",
  nothing_useful: "Nada útil en lo nuevo",
  not_useful: "El artículo no dejaba una práctica",
  low_score: "Práctica poco útil (descartada)",
  brand: "Mencionaba otra marca (descartada)",
  unsafe_in: "Texto sospechoso (descartado)",
  odd_format: "Formato extraño (descartado)",
  shape: "El modelo no respondió en el formato pedido",
  fetch: "No se pudo leer la fuente",
  empty_feed: "La fuente no tenía artículos legibles",
};
const kindLabel: Record<string, [string, string]> = {
  answer: ["Respuesta de IA", "confirmed"],
  guide: ["Respuesta de la guía", "completed"],
  refused: ["Rechazada", "warning"],
  flag_input: ["Pregunta sospechosa", "failed"],
  flag_output: ["Respuesta frenada", "failed"],
  error: ["Error", "failed"],
  limit: ["Límite", "pending"],
  blocked: ["Bloqueada", "failed"],
  off: ["IA apagada", "cancelled"],
  feedback_up: ["Le sirvió", "confirmed"],
  feedback_down: ["No le sirvió", "warning"],
  check: ["Revisión", "completed"],
};
const reason = (code: string | null | undefined) => (code ? (reasonLabel[code] ?? code) : "—");
const usd = (n: number) => new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 }).format(n);
const num = (n: number) => n.toLocaleString("es-MX");
/** A typical question: the guide excerpts and the rules in, a short answer out. */
const perAnswer = (id: string) => {
  const m = modelOf(id);
  return m ? neuronsFor(m, 1800, 260) : 0;
};

/** What the assistant is doing right now, as the team should read it. */
function stateOf(d: AiHealth) {
  const spent = d.today.neurons / Math.max(1, d.settings.dailyBudget);
  if (!d.configured) return { mark: "off" as AgentState, tone: "bad", title: "Sin conexión con la IA", text: "Faltan los permisos de Workers AI. Mientras tanto responde la guía." };
  if (!d.settings.enabled) return { mark: "off" as AgentState, tone: "warn", title: "Apagado", text: "El equipo recibe respuestas de la guía, sin modelo." };
  if (d.check.ok === false) return { mark: "guard" as AgentState, tone: "bad", title: "La última revisión falló", text: `${reason(d.check.detail)} · ${moment(d.check.at)}. Responde la guía hasta que vuelva.` };
  if (spent >= 1) return { mark: "guard" as AgentState, tone: "warn", title: "Presupuesto de hoy agotado", text: "Hasta mañana responde la guía. Nadie se queda sin respuesta." };
  if (spent * 100 >= d.settings.saveAt) return { mark: "guard" as AgentState, tone: "warn", title: "Modo ahorro", text: `Va en ${Math.round(spent * 100)} % del presupuesto: respuestas más cortas.` };
  return { mark: "idle" as AgentState, tone: "ok", title: "Funcionando bien", text: d.check.at ? `Revisado ${moment(d.check.at)}${d.check.ms ? ` · respondió en ${(d.check.ms / 1000).toFixed(1)} s` : ""}` : "Aún sin revisión automática." };
}

export function AiHealthScreen() {
  // Only owners and administrators reach Salud de IA (cala_ai_health checks it): they may do everything here.
  const can = (..._roles: string[]) => true;
  const { data: d, error, reload } = useView<AiHealth>("ai");
  const { act, busy } = useAct(reload);
  if (!d) return <Pending error={error} reload={reload} />;
  const state = stateOf(d);
  const spent = d.today.neurons / Math.max(1, d.settings.dailyBudget);
  const model = modelOf(d.settings.model);
  const totalWeek = d.week.answers + d.week.guide;
  const liked = d.week.useful + d.week.notUseful;
  return (
    <>
      <SectionTitle title="Salud de IA" description="El asistente «Pregúntale a CALA» (Workers AI de la cuenta de Cloudflare de este sitio): si funciona, cuánto cuesta, quién lo usa y quién intentó engañarlo. Nunca se guarda lo que escriben: solo el tipo de evento.">
        <button className="button secondary" onClick={() => void reload()}>
          <Icon name="sync" />
          Actualizar
        </button>
      </SectionTitle>

      <section className={`panel ai-health-hero ${state.tone}`} aria-live="polite">
        <AgentMark state={busy === "ai.check" ? "thinking" : state.mark} size={64} label={state.title} />
        <div>
          <h2>{state.title}</h2>
          <p>{state.text}</p>
        </div>
        {can("maintenance", "support") && (
          <button className="button secondary" disabled={!!busy} onClick={() => void act<{ result: { ok: boolean; reason?: string; ms?: number } }>({ type: "ai.check" }, (r) => (r.result.ok ? `Respondió en ${((r.result.ms ?? 0) / 1000).toFixed(1)} s.` : `No respondió: ${reason(r.result.reason)}.`), "Probando…")}>
            Probar ahora
          </button>
        )}
      </section>

      <div className="platform-tiles ai-health-tiles">
        <div className="panel platform-tile">
          <small>Preguntas hoy</small>
          <strong>{num(d.today.questions)}</strong>
          <span>
            {d.today.people} {d.today.people === 1 ? "persona" : "personas"} · {d.today.answers} con IA · {d.today.guide} de la guía
          </span>
        </div>
        <div className="panel platform-tile">
          <small>Gasto de hoy</small>
          <strong>{usd(dollarsFor(d.today.neurons))}</strong>
          <span>
            {num(d.today.neurons)} de {num(d.settings.dailyBudget)} neuronas · 10 000 gratis
          </span>
          <div className={`billing-meter ${spent >= 1 ? "full" : spent * 100 >= d.settings.saveAt ? "near" : ""}`}>
            <div className="billing-meter-track" aria-hidden="true">
              <i style={{ width: `${Math.min(100, spent * 100)}%` }} />
            </div>
          </div>
        </div>
        <div className="panel platform-tile">
          <small>Le sirvió (7 días)</small>
          <strong>{liked ? `${Math.round((d.week.useful / liked) * 100)} %` : "—"}</strong>
          <span>
            {liked ? `${d.week.useful} sí · ${d.week.notUseful} no` : "Sin opiniones aún"} · {d.today.ms ? `${(d.today.ms / 1000).toFixed(1)} s promedio` : "sin tiempos hoy"}
          </span>
        </div>
      </div>

      <div className="platform-grid">
        <Panel title="Estado">
          <ul className="platform-list">
            <Health ok={d.configured} label="Conexión con Workers AI" detail={d.configured ? "Lista" : "Falta el permiso Workers AI en la clave de Cloudflare"} />
            <Health ok={d.settings.enabled ? true : "warn"} label="Asistente" detail={d.settings.enabled ? "Encendido para todo el equipo" : "Apagado: responde la guía"} />
            <Health ok={d.check.ok === null ? "warn" : d.check.ok} label="Revisión automática (cada hora)" detail={d.check.at ? `${d.check.ok ? "Respondió" : reason(d.check.detail)} · ${moment(d.check.at)}${d.check.ms ? ` · ${(d.check.ms / 1000).toFixed(1)} s` : ""}` : "Aún no corre"} />
            <Health ok={cronAlive(d.maintainedAt ?? undefined)} label="Mantenimiento" detail={`Borra registros de más de 30 días y cierra los que quedaron a medias · ${moment(d.maintainedAt)}`} />
            <Health ok={!d.today.errors ? true : "warn"} label="Errores hoy" detail={`${d.today.errors} errores · ${d.week.errors} en 7 días`} />
            <Health ok={!d.today.flags ? true : "warn"} label="Intentos de engaño hoy" detail={`${d.today.flags} hoy · ${d.week.flags} en 7 días · ${d.blocks.filter((b) => b.active).length} personas bloqueadas`} />
          </ul>
          <dl className="platform-facts ai-health-facts">
            <div>
              <dt>Modelo</dt>
              <dd>{model ? `${model.name} (${model.maker})` : d.settings.model}</dd>
            </div>
            <div>
              <dt>Costo aprox. por respuesta</dt>
              <dd>{num(perAnswer(d.settings.model))} neuronas</dd>
            </div>
            <div>
              <dt>Límite diario por persona</dt>
              <dd>{d.settings.dailyLimit} preguntas</dd>
            </div>
            <div>
              <dt>Resueltas en 7 días</dt>
              <dd>{totalWeek ? `${Math.round((d.week.answers / totalWeek) * 100)} % con IA` : "—"}</dd>
            </div>
          </dl>
        </Panel>

        <Chart series={d.series} />

        <Panel title="Quién lo usa" action={<small className="muted">7 días</small>} empty={!d.people.length && "Nadie ha preguntado esta semana."}>
          {d.people.map((p) => (
            <div key={p.id} className="platform-row static">
              <span>
                <strong>{p.name ?? p.email ?? "Sin nombre"}</strong>
                <small>
                  {p.email ?? "—"} · {p.today} hoy
                </small>
              </span>
              <span className="ai-health-count">
                {p.questions}
                {p.flags > 0 && <Badge status="failed">{p.flags} sospechosas</Badge>}
              </span>
            </div>
          ))}
        </Panel>

        <Panel title="Bloqueos" empty={!d.blocks.length && "Nadie bloqueado ni con avisos."}>
          <p className="platform-help">
            {d.settings.strikes} intentos en 24 h bloquean {d.settings.blockHours} h; si reincide, {d.settings.repeatDays} días. Se levantan solos.
          </p>
          {d.blocks.map((b) => (
            <div key={b.id} className="platform-row static">
              <span>
                <strong>{b.name ?? b.email ?? "Sin nombre"}</strong>
                <small>
                  {reason(b.reason)} · {b.strikes} avisos · {b.times} {b.times === 1 ? "bloqueo" : "bloqueos"}
                  {b.active && b.until ? ` · hasta ${moment(b.until)}` : ""}
                </small>
              </span>
              {b.active ? <Badge status="failed">Bloqueado</Badge> : <Badge status="warning">Con avisos</Badge>}
              {can("support") && (
                <button className="button secondary" disabled={!!busy} onClick={() => void act({ type: "ai.unblock", id: b.id }, "Desbloqueado y avisos en cero.")}>
                  Desbloquear
                </button>
              )}
            </div>
          ))}
        </Panel>

        <Panel title="Motivos" action={<small className="muted">7 días</small>} empty={!d.reasons.length && "Ningún rechazo ni error esta semana."}>
          <ul className="platform-bars">
            {d.reasons.map((r) => (
              <li key={`${r.kind}-${r.reason}`}>
                <span>
                  {reason(r.reason === "—" ? null : r.reason)} <small className="muted">· {kindLabel[r.kind]?.[0] ?? r.kind}</small>
                </span>
                <b>{r.count}</b>
                <i style={{ width: `${(r.count / Math.max(...d.reasons.map((x) => x.count))) * 100}%` }} />
              </li>
            ))}
          </ul>
        </Panel>

        {can("maintenance", "support") && <TryIt />}
        {can("maintenance") && <SettingsForm key={d.settings.updatedAt ?? "new"} settings={d.settings} busy={!!busy} save={(s) => act({ type: "ai.save", ...s }, "Ajustes guardados.")} />}
      </div>
      <Knowledge canEdit={can("maintenance")} canReview={can("maintenance", "support")} />
      <Logs />
    </>
  );
}

type LearnSource = { id: number; url: string; label: string; lang: "es" | "en"; active: boolean; fetchedAt: string | null; ok: boolean | null; detail: string | null; learned: number };
type LearnTip = { id: number; origin: "cala" | "learned"; topic: string; title: string; text: string; status: "published" | "pending" | "retired"; score: number | null; source: string | null; at: string };
type Learn = {
  enabled: boolean;
  review: boolean;
  learnedAt: string | null;
  counts: { published: number; pending: number; retired: number; learned: number; month: number };
  neurons: number;
  sources: LearnSource[];
  tips: LearnTip[];
};
const topicLabel: Record<string, string> = {
  directas: "Reservas por el sitio web",
  marketing: "Marketing",
  precios: "Precios",
  huespedes: "Huéspedes",
  resenas: "Reseñas",
  distribucion: "Canales",
  temporada: "Temporadas",
  operacion: "Operación",
};
const tipFilters: [string, string][] = [
  ["", "Publicadas"],
  ["pending", "Por revisar"],
  ["learned", "Aprendidas"],
  ["retired", "Retiradas"],
];
const host = (url: string) => url.replace(/^https:\/\//, "").split("/")[0].replace(/^www\./, "");

/**
 * What the consultant knows: the practices it quotes when someone asks how to
 * sell more, and the public pages it learns from (one an hour, each once a
 * week, a few neurons an article). The team can retire any practice.
 */
function Knowledge({ canEdit, canReview }: { canEdit: boolean; canReview: boolean }) {
  const { data: k, error, reload } = useView<Learn>("ai_learn");
  const { act, busy } = useAct(reload);
  const [filter, setFilter] = useState("");
  const [source, setSource] = useState({ url: "", label: "", lang: "es" });
  if (!k)
    return (
      <section className="panel platform-panel ai-learn">
        <Pending error={error} reload={reload} />
      </section>
    );
  const tips = k.tips.filter((t) => (filter === "" ? t.status === "published" : filter === "learned" ? t.origin === "learned" : t.status === filter));
  const learn = () =>
    act<{ result: { skipped?: string; added?: number; read?: number; ok?: boolean } }>(
      { type: "ai.learn.run" },
      (r) =>
        r.result.skipped === "nothing_due"
          ? "Todas las fuentes ya se leyeron esta semana."
          : r.result.skipped
            ? `No se pudo aprender ahora (${r.result.skipped === "not_configured" ? "IA sin configurar" : r.result.skipped}).`
            : r.result.ok === false
              ? "La fuente no se pudo leer; queda anotado."
              : `Leyó ${r.result.read ?? 0} artículos nuevos y aprendió ${r.result.added ?? 0} prácticas.`,
      "Leyendo…",
    );
  return (
    <section className="panel platform-panel ai-learn">
      <header>
        <h2>Conocimiento del consultor</h2>
        <small className="muted">Buenas prácticas que usa al aconsejar · aprende de una fuente por hora, cada una una vez por semana</small>
      </header>
      <div className="ai-learn-stats">
        <span>
          <strong>{num(k.counts.published)}</strong> publicadas
        </span>
        <span>
          <strong>{num(k.counts.month)}</strong> aprendidas en 30 días
        </span>
        {k.counts.pending > 0 && (
          <span>
            <strong>{num(k.counts.pending)}</strong> por revisar
          </span>
        )}
        <span>
          <strong>{num(k.neurons)}</strong> neuronas en 30 días (≈ {usd(dollarsFor(k.neurons + 10000))})
        </span>
        <span>Última lectura: {k.learnedAt ? moment(k.learnedAt) : "aún no"}</span>
      </div>

      {canEdit && (
        <div className="ai-learn-controls">
          <label className="field checkbox">
            <span>Aprender de fuentes públicas</span>
            <input type="checkbox" checked={k.enabled} disabled={!!busy} onChange={(e) => void act({ type: "ai.learn.settings", enabled: e.target.checked }, e.target.checked ? "Aprendizaje encendido." : "Aprendizaje apagado.")} />
          </label>
          <label className="field checkbox">
            <span>Revisar antes de publicar</span>
            <input type="checkbox" checked={k.review} disabled={!!busy} onChange={(e) => void act({ type: "ai.learn.settings", review: e.target.checked }, e.target.checked ? "Las prácticas nuevas esperarán tu revisión." : "Las prácticas que pasen los filtros se publican solas.")} />
          </label>
          <button className="button secondary" disabled={!!busy || !k.enabled} onClick={() => void learn()}>
            {busy === "ai.learn.run" ? <AgentMark state="thinking" size={18} /> : <Icon name="sync" />}
            Aprender ahora
          </button>
        </div>
      )}

      <Filters label="Prácticas" value={filter} onChange={setFilter} options={tipFilters} />
      {!tips.length ? (
        <p className="muted">{filter === "pending" ? "Nada por revisar." : "Nada en este grupo todavía."}</p>
      ) : (
        <ul className="ai-tip-list">
          {tips.map((t) => (
            <li key={t.id} data-status={t.status}>
              <div>
                <span className="ai-tip-meta">
                  <Badge status={t.status === "published" ? "confirmed" : t.status === "pending" ? "pending" : "cancelled"}>
                    {t.status === "published" ? "Publicada" : t.status === "pending" ? "Por revisar" : "Retirada"}
                  </Badge>
                  <small>
                    {[topicLabel[t.topic] ?? t.topic, t.origin === "cala" ? "Escrita por CALA" : `Aprendida${t.source ? ` de ${t.source}` : ""}`, t.score != null && `${t.score}/10`, moment(t.at)].filter(Boolean).join(" · ")}
                  </small>
                </span>
                <strong>{t.title}</strong>
                <p>{t.text}</p>
              </div>
              {canReview && (
                <span className="ai-tip-actions">
                  {t.status !== "published" && (
                    <button className="button secondary" disabled={!!busy} onClick={() => void act({ type: "ai.tip", id: t.id, status: "published" }, "Práctica publicada.")}>
                      Publicar
                    </button>
                  )}
                  {t.status !== "retired" && (
                    <button className="button secondary" disabled={!!busy} onClick={() => void act({ type: "ai.tip", id: t.id, status: "retired" }, "Práctica retirada.")}>
                      Retirar
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3 className="ai-learn-sub">Fuentes</h3>
      <ul className="ai-source-list">
        {k.sources.map((s) => (
          <li key={s.id} data-active={s.active}>
            <span>
              <strong>{s.label}</strong>
              <small>
                {[host(s.url), s.lang === "es" ? "Español" : "Inglés", s.fetchedAt ? `leída ${moment(s.fetchedAt)}` : "sin leer", s.ok === false && (s.detail ?? "falló"), s.ok && s.detail, `${num(s.learned)} ${s.learned === 1 ? "aprendida" : "aprendidas"} en total`]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
            {canEdit && (
              <span className="ai-tip-actions">
                <button
                  className="button secondary"
                  disabled={!!busy || !s.active || !k.enabled}
                  onClick={async () => {
                    if (await act({ type: "ai.source", id: s.id, now: true }, "Fuente en turno.")) await learn();
                  }}
                >
                  Leer ahora
                </button>
                <button className="button secondary" disabled={!!busy} onClick={() => void act({ type: "ai.source", id: s.id, active: !s.active }, s.active ? "Fuente en pausa." : "Fuente activa.")}>
                  {s.active ? "Pausar" : "Activar"}
                </button>
                <button className="button secondary" disabled={!!busy} onClick={() => void act({ type: "ai.source.delete", id: s.id }, "Fuente quitada.")} aria-label={`Quitar ${s.label}`}>
                  <Icon name="trash" />
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          className="ai-source-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act({ type: "ai.source", url: source.url.trim(), label: source.label.trim(), lang: source.lang }, "Fuente agregada.")) setSource({ url: "", label: "", lang: "es" });
          }}
        >
          <label className="field">
            <span>Dirección del feed (RSS o Atom)</span>
            <input type="url" required inputMode="url" pattern="https://.+" placeholder="https://ejemplo.com/feed/" value={source.url} onChange={(e) => setSource({ ...source, url: e.target.value })} />
          </label>
          <label className="field">
            <span>Nombre</span>
            <input required maxLength={80} value={source.label} onChange={(e) => setSource({ ...source, label: e.target.value })} />
          </label>
          <label className="field">
            <span>Idioma</span>
            <select value={source.lang} onChange={(e) => setSource({ ...source, lang: e.target.value })}>
              <option value="es">Español</option>
              <option value="en">Inglés</option>
            </select>
          </label>
          <button className="button primary" disabled={!!busy}>
            Agregar fuente
          </button>
        </form>
      )}
    </section>
  );
}

/** 30 days, one series at a time: questions or spend. Hover or focus a day for its numbers. */
function Chart({ series }: { series: AiHealth["series"] }) {
  const [metric, setMetric] = useState<"questions" | "neurons">("questions");
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...series.map((s) => s[metric]));
  const short = (iso: string) => new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
  const value = (s: AiHealth["series"][number]) => (metric === "questions" ? `${num(s.questions)} preguntas` : `${num(s.neurons)} neuronas · ${usd(dollarsFor(s.neurons))}`);
  const total = series.reduce((sum, s) => sum + s[metric], 0);
  return (
    <Panel
      title={metric === "questions" ? "Preguntas por día" : "Consumo por día"}
      action={
        <Filters
          label="Qué mostrar"
          value={metric}
          onChange={(v) => setMetric(v as typeof metric)}
          options={[
            ["questions", "Preguntas"],
            ["neurons", "Consumo"],
          ]}
        />
      }
    >
      <p className="platform-help">
        Últimos 30 días: {metric === "questions" ? `${num(total)} preguntas` : `${num(total)} neuronas`} · máximo {num(max === 1 && !total ? 0 : max)} en un día
      </p>
      <div className="ai-chart" role="img" aria-label={`${metric === "questions" ? "Preguntas" : "Neuronas"} por día, últimos 30 días`}>
        {series.map((s) => (
          <span key={s.day} className="ai-chart-col" tabIndex={0} aria-label={`${short(s.day)}: ${value(s)}`}>
            <i style={{ height: s[metric] ? `max(3px, ${(s[metric] / max) * 100}%)` : 0 }} />
            <em role="tooltip">
              <b>{short(s.day)}</b>
              {value(s)}
              {(s.errors > 0 || s.flags > 0) && <small>{[s.errors && `${s.errors} errores`, s.flags && `${s.flags} sospechosas`].filter(Boolean).join(" · ")}</small>}
            </em>
          </span>
        ))}
      </div>
      <div className="ai-chart-axis" aria-hidden="true">
        <span>{series[0] && short(series[0].day)}</span>
        <span>Hoy</span>
      </div>
      <button className="link-button ai-chart-table-toggle" aria-expanded={table} onClick={() => setTable(!table)}>
        {table ? "Ocultar tabla" : "Ver como tabla"}
      </button>
      {table && (
        <table className="platform-table">
          <thead>
            <tr>
              <th>Día</th>
              <th>Preguntas</th>
              <th>Neuronas</th>
              <th>Errores</th>
              <th>Sospechosas</th>
            </tr>
          </thead>
          <tbody>
            {[...series].reverse().map((s) => (
              <tr key={s.day}>
                <td>{short(s.day)}</td>
                <td>{num(s.questions)}</td>
                <td>{num(s.neurons)}</td>
                <td>{s.errors}</td>
                <td>{s.flags}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

/** Ask as if a customer would: same rules, a test account, nothing of a real hotel. */
function TryIt() {
  const { act, busy } = useAct();
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<Tried | null>(null);
  return (
    <Panel title="Consola de prueba">
      <p className="platform-help">Pregunta como lo haría alguien del equipo, o intenta engañarlo. No cuenta en el límite de nadie, pero sí en el gasto del día.</p>
      <form
        className="platform-note"
        onSubmit={async (e) => {
          e.preventDefault();
          setResult(null);
          await act<{ result: Tried }>({ type: "ai.try", question }, (r) => {
            setResult(r.result);
            return r.result.mode === "ai" ? "Respondió la IA." : r.result.mode === "refused" ? "La pregunta fue rechazada." : "Respondió la guía.";
          }, "Preguntando…");
        }}
      >
        <textarea rows={3} maxLength={600} required minLength={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="¿Cómo conecto mi calendario de Airbnb?" aria-label="Pregunta de prueba" />
        <button className="button primary" disabled={!!busy || question.trim().length < 2}>
          {busy ? <AgentMark state="thinking" size={18} /> : null}
          Preguntar
        </button>
      </form>
      {result && (
        <div className="ai-try-result">
          <div className="ai-try-meta">
            <Badge status={result.mode === "ai" ? "confirmed" : result.mode === "refused" ? "failed" : "completed"}>{result.mode === "ai" ? "IA" : result.mode === "refused" ? "Rechazada" : "Guía"}</Badge>
            {result.reason && <span>{reason(result.reason)}</span>}
            {result.blockedOutput && <span>Frenada: {reason(result.blockedOutput)}</span>}
            {result.error && <span>Error: {reason(result.error)}</span>}
            {result.ms != null && <span>{(result.ms / 1000).toFixed(1)} s</span>}
            {result.neurons != null && <span>{num(result.neurons)} neuronas</span>}
            {result.tokens && (
              <span>
                {result.tokens.input} → {result.tokens.output} tokens
              </span>
            )}
          </div>
          <blockquote className="platform-quote">
            <p>{result.text}</p>
            {result.sources.length > 0 && <small>Fuentes: {result.sources.map((s) => s.title).join(" · ")}</small>}
          </blockquote>
        </div>
      )}
    </Panel>
  );
}

function SettingsForm({ settings, busy, save }: { settings: Settings; busy: boolean; save: (s: Omit<Settings, "updatedAt" | "updatedBy">) => Promise<boolean> }) {
  const [s, setS] = useState(settings);
  const int = (key: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, [key]: Math.max(0, Math.round(Number(e.target.value) || 0)) });
  const model = modelOf(s.model);
  const answers = useMemo(() => Math.floor(s.dailyBudget / Math.max(1, perAnswer(s.model))), [s.dailyBudget, s.model]);
  const monthly = dollarsFor(s.dailyBudget) * 30;
  return (
    <Panel title="Ajustes">
      <form
        className="ai-settings"
        onSubmit={(e) => {
          e.preventDefault();
          const { updatedAt: _a, updatedBy: _b, ...rest } = s;
          void _a;
          void _b;
          void save(rest);
        }}
      >
        <fieldset disabled={busy}>
          <label className="field checkbox">
            <span>Asistente encendido</span>
            <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
          </label>
          <label className="field">
            <span>Modelo</span>
            <select value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })}>
              {AI_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.maker} · ~{num(perAnswer(m.id))} neuronas{m.paid ? " · Workers Paid" : ""}
                </option>
              ))}
            </select>
            {model && <small className="helper">{model.note}</small>}
          </label>
          <div className="form-grid">
            <label className="field">
              <span>Preguntas al día por persona</span>
              <input type="number" inputMode="numeric" min={0} max={500} value={s.dailyLimit} onChange={int("dailyLimit")} />
            </label>
            <label className="field">
              <span>Presupuesto diario (neuronas)</span>
              <input type="number" inputMode="numeric" min={0} max={5000000} step={1000} value={s.dailyBudget} onChange={int("dailyBudget")} />
              <small className="helper">
                ≈ {usd(dollarsFor(s.dailyBudget))} al día (máx. {usd(monthly)} al mes) · unas {num(answers)} respuestas. {usd(0.5)} = {num(neuronsForDollars(0.5))}.
              </small>
            </label>
            <label className="field">
              <span>Ahorro desde (% del presupuesto)</span>
              <input type="number" inputMode="numeric" min={10} max={100} value={s.saveAt} onChange={int("saveAt")} />
            </label>
            <label className="field">
              <span>Intentos antes de bloquear</span>
              <input type="number" inputMode="numeric" min={1} max={20} value={s.strikes} onChange={int("strikes")} />
            </label>
            <label className="field">
              <span>Bloqueo (horas)</span>
              <input type="number" inputMode="numeric" min={1} max={720} value={s.blockHours} onChange={int("blockHours")} />
            </label>
            <label className="field">
              <span>Si reincide (días)</span>
              <input type="number" inputMode="numeric" min={1} max={90} value={s.repeatDays} onChange={int("repeatDays")} />
            </label>
          </div>
          {settings.updatedBy && (
            <p className="platform-help">
              Último cambio: {settings.updatedBy} · {moment(settings.updatedAt)}
            </p>
          )}
          <button className="button primary">Guardar ajustes</button>
        </fieldset>
      </form>
    </Panel>
  );
}

const groups: [string, string][] = [
  ["", "Todo"],
  ["answers", "Respuestas"],
  ["security", "Seguridad"],
  ["errors", "Errores"],
  ["limits", "Límites"],
  ["checks", "Revisiones"],
];

/** The last 200 events of a kind. Codes only: never what someone wrote. */
function Logs() {
  const [group, setGroup] = useState("");
  const { data, error, reload } = useView<AiEvent[]>("ai_events", { group });
  return (
    <section className="panel platform-panel ai-logs">
      <header>
        <h2>Registro</h2>
        <small className="muted">30 días · sin el texto de las preguntas</small>
      </header>
      <Filters label="Tipo de evento" value={group} onChange={setGroup} options={groups} />
      {!data ? (
        <Pending error={error} reload={reload} />
      ) : !data.length ? (
        <p className="muted">Nada en este grupo.</p>
      ) : (
        <ul className="ai-log-list">
          {data.map((e) => {
            const [label, status] = kindLabel[e.kind] ?? [e.kind, "draft"];
            return (
              <li key={e.id}>
                <time dateTime={e.at}>{moment(e.at)}</time>
                <Badge status={e.kind === "check" && e.reason ? "failed" : status}>{e.kind === "check" && e.reason ? "Revisión fallida" : label}</Badge>
                <span>
                  <strong>{e.feature === "check" ? "Revisión automática" : e.feature === "try" ? "Consola de prueba" : e.feature === "learn" ? "Aprendizaje automático" : (e.person ?? "—")}</strong>
                  <small>
                    {[e.reason && reason(e.reason), e.topic, e.ms != null && `${(e.ms / 1000).toFixed(1)} s`, e.neurons ? `${num(e.neurons)} neuronas` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
