"use client";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AgentMark, type AgentState } from "@/cala/components/ai/agent-mark";
import { startNavigation } from "@/cala/components/ui/loading-layer";
import { Icon } from "@/cala/components/ui/primitives";
import { guide } from "@/cala/domain/help/guide";
import { buildInsight } from "@/cala/domain/analytics/insight";
import { money } from "@/cala/lib/format";
import { api, useWorkspace } from "@/cala/features/workspace/context";
import { useMobileLayout, useOnline } from "@/cala/features/mobile/device";
import { useI18n } from "@/cala/lib/i18n";
import { useRouter as usePanelRouter } from "next/navigation";
import { suggestionsFor } from "./suggestions";

type Mode = "ai" | "guide" | "refused" | "limit" | "blocked" | "consent" | "error";
type Choice = "account" | "general";
/** Who may let the assistant read the business's numbers (the server checks it too). */
const CONSULT_ROLES = ["owner", "admin", "manager"];
type Source = { path: string; title: string };
type Reply = {
  id: number | null;
  mode: Exclude<Mode, "error">;
  text: string;
  sources: Source[];
  limit: number | null;
  remaining: number | null;
  sig?: string;
  until?: string | null;
  warning?: { strikes: number; max: number } | null;
};
type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  sig?: string;
  mode?: Mode;
  sources?: Source[];
  eventId?: number | null;
  rated?: "up" | "down";
  /** Shown with its entrance once; read back from storage without it. */
  fresh?: boolean;
  warning?: Reply["warning"];
  /** consent: the question waiting for the person's choice, and the choice once made. */
  question?: string;
  choice?: Choice;
  /** Shown, never sent to the assistant as part of the conversation. */
  local?: boolean;
};
type Status = { enabled: boolean; limit: number; remaining: number; until: string | null; guide: boolean };

const MAX = 600;
const KEEP = 30;
/** Words appear one after another, then all at once past this many. */
const WORD_STEP = 22;
const WORD_CAP = 90;
const uid = () => Math.random().toString(36).slice(2, 10);

/** **bold**, numbered and bulleted lists and paragraphs; never HTML. Words optionally staggered. */
function RichText({ text, animate }: { text: string; animate: boolean }) {
  let n = 0;
  const words = (chunk: string, strong: boolean) =>
    chunk.split(/(\s+)/).map((part, i) => {
      if (!part) return null;
      if (/^\s+$/.test(part) || !animate) return <Fragment key={i}>{strong && !/^\s+$/.test(part) ? <strong>{part}</strong> : part}</Fragment>;
      const word = (
        <span key={i} className="ai-w" style={{ "--i": Math.min(n++, WORD_CAP) } as React.CSSProperties}>
          {part}
        </span>
      );
      return strong ? <strong key={i}>{word}</strong> : word;
    });
  const inline = (line: string) => line.split(/(\*\*[^*]+\*\*)/).map((seg, i) => <Fragment key={i}>{/^\*\*[^*]+\*\*$/.test(seg) ? words(seg.slice(2, -2), true) : words(seg, false)}</Fragment>);
  const blocks = text.split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, b) => {
        const lines = block.split("\n").filter((l) => l.trim());
        const numbered = lines.length > 0 && lines.every((l) => /^\s*\d+[.)]\s+/.test(l));
        const bullets = lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l));
        if (numbered || bullets) {
          const items = lines.map((l, i) => <li key={i}>{inline(l.replace(/^\s*(\d+[.)]|[-*•])\s+/, ""))}</li>);
          return numbered ? <ol key={b}>{items}</ol> : <ul key={b}>{items}</ul>;
        }
        return (
          <p key={b}>
            {lines.map((l, i) => (
              <Fragment key={i}>
                {i > 0 && <br />}
                {inline(l.replace(/^\s*[-*•]\s+/, "• "))}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const revealMs = (text: string) => Math.min(wordCount(text), WORD_CAP) * WORD_STEP + 480;

export function AssistantSheet({ section, initialQuestion, onClose }: { section: string; initialQuestion?: string; onClose: () => void }) {
  const { data } = useWorkspace();
  const { t, locale } = useI18n();
  const mobile = useMobileLayout();
  const online = useOnline();
  const router = usePanelRouter();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const storeKey = `cala-ai:${data.currentUser.id}:${data.currentOrganizationId}`;
  const [messages, setMessages] = useState<Message[]>(() => {
    try {
      return (JSON.parse(sessionStorage.getItem(storeKey) ?? "[]") as Message[]).map((m) => ({ ...m, fresh: false }));
    } catch {
      return [];
    }
  });
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState(initialQuestion ?? "");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(0);
  const [writing, setWriting] = useState(false);
  const [rippled, setRippled] = useState(0);
  const [closing, setClosing] = useState(false);
  // Asked once a conversation: may the consultant read this business's numbers?
  const [consent, setConsent] = useState<Choice | null>(() => {
    try {
      const saved = sessionStorage.getItem(`${storeKey}:consent`);
      return saved === "account" || saved === "general" ? saved : null;
    } catch {
      return null;
    }
  });
  const role = data.memberships?.find((m) => m.userId === data.currentUser.id && m.organizationId === data.currentOrganizationId)?.role ?? "";
  const mayAnalyze = CONSULT_ROLES.includes(role);
  const [consulting, setConsulting] = useState(false);

  // The native dialog: focus stays inside, Escape closes, the page behind waits.
  useEffect(() => {
    const d = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    d?.showModal();
    const frame = requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(frame);
      d?.close();
      previous?.focus?.();
    };
  }, []);
  const close = useCallback(() => {
    // The exit plays first, unless the person prefers no motion.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return onClose();
    setClosing(true);
    setTimeout(onClose, 220);
  }, [onClose]);

  useEffect(() => {
    void api<Status>("/api/assistant", { method: "POST", body: JSON.stringify({ type: "status" }) }, false)
      .then(setStatus)
      .catch(() => null);
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(storeKey, JSON.stringify(messages.slice(-KEEP).map(({ fresh: _fresh, ...m }) => (void _fresh, m))));
    } catch {
      /* private mode: the conversation lives only on screen */
    }
  }, [messages, storeKey]);
  useEffect(() => {
    try {
      if (consent) sessionStorage.setItem(`${storeKey}:consent`, consent);
      else sessionStorage.removeItem(`${storeKey}:consent`);
    } catch {
      /* private mode */
    }
  }, [consent, storeKey]);
  const lastId = messages.at(-1)?.id;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [lastId, busy]);
  // What the assistant is doing, said in words while it thinks.
  useEffect(() => {
    if (!busy) return;
    setPhase(0);
    const timers = [700, 1900, 6500].map((ms, i) => setTimeout(() => setPhase(i + 1), ms));
    return () => timers.forEach(clearTimeout);
  }, [busy]);

  const blockedUntil = status?.until && Date.parse(status.until) > Date.now() ? status.until : null;
  const outOfQuestions = status ? status.remaining <= 0 : false;
  const last = messages.at(-1);
  const markState: AgentState = busy
    ? "thinking"
    : writing
      ? "writing"
      : blockedUntil || outOfQuestions || (last?.role === "assistant" && (last.mode === "refused" || last.mode === "blocked" || last.mode === "limit"))
        ? "guard"
        : rippled
          ? "done"
          : status?.guide
            ? "off"
            : "idle";

  const situation = {
    noProperties: !data.properties?.length,
  };
  const suggestions = suggestionsFor(section, locale, situation);
  const screen = useMemo(() => guide.find((g) => g.path === section)?.[locale].title, [section, locale]);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? t("Buenos días") : hour < 19 ? t("Buenas tardes") : t("Buenas noches");
  const firstName = data.currentUser.name?.split(" ")[0] ?? "";

  /**
   * `choice` answers the consent question: the same question is asked again,
   * with the business's numbers (built here, from what the panel already has)
   * or for general advice. The bubble shows the choice, not the question twice.
   */
  async function send(raw: string, answer?: { choice: Choice; label: string }) {
    const question = raw.trim().slice(0, MAX);
    if (question.length < 2 || busy || !online) return;
    const said = messages.filter((m) => !m.local && m.mode !== "consent");
    // When answering the consent question, the question itself is the one asked again.
    if (answer && said.at(-1)?.role === "user") said.pop();
    const history = said
      .filter((m) => m.role === "user" || m.sig)
      .slice(-12)
      .map((m) => ({ role: m.role, text: m.text, sig: m.sig }));
    const choice = answer?.choice ?? consent;
    if (answer) setConsent(answer.choice);
    setMessages((list) => [
      ...list.map((m) => (answer && m.mode === "consent" && !m.choice ? { ...m, choice: answer.choice } : m)),
      answer ? { id: uid(), role: "user", text: answer.label, fresh: true, local: true } : { id: uid(), role: "user", text: question, fresh: true },
    ]);
    setDraft("");
    setBusy(true);
    setConsulting(choice === "account");
    try {
      const property = data.properties.find((p) => p.id === data.currentPropertyId);
      const insight =
        choice === "account" && mayAnalyze
          ? (() => {
              try {
                return buildInsight(data, (minor) => money(minor, property?.currency ?? "MXN"));
              } catch {
                return undefined;
              }
            })()
          : undefined;
      const reply = await api<Reply>(
        "/api/assistant",
        {
          method: "POST",
          body: JSON.stringify({ type: "ask", question, history, locale, path: section, screen, ...(choice ? { consult: choice, insight } : {}) }),
          signal: AbortSignal.timeout(45000),
        },
        false,
      );
      setMessages((list) => [
        ...list,
        {
          id: uid(),
          role: "assistant",
          text: reply.text,
          sig: reply.sig,
          mode: reply.mode,
          sources: reply.sources,
          eventId: reply.id,
          fresh: true,
          warning: reply.warning,
          question: reply.mode === "consent" ? question : undefined,
        },
      ]);
      setStatus((s) => (s ? { ...s, remaining: reply.remaining ?? s.remaining, until: reply.mode === "blocked" ? (reply.until ?? s.until) : s.until } : s));
      setWriting(true);
      const ms = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : revealMs(reply.text);
      setTimeout(() => {
        setWriting(false);
        setRippled((r) => r + 1);
        setTimeout(() => setRippled(0), 1100);
      }, ms);
    } catch (e) {
      setMessages((list) => [
        ...list,
        { id: uid(), role: "assistant", mode: "error", fresh: true, text: e instanceof Error && e.message ? e.message : t("No pude responder ahora. Intenta de nuevo en un momento.") },
      ]);
    } finally {
      setBusy(false);
      setConsulting(false);
      if (!mobile) field.current?.focus({ preventScroll: true });
    }
  }

  async function rate(message: Message, useful: boolean) {
    if (!message.eventId || message.rated) return;
    setMessages((list) => list.map((m) => (m.id === message.id ? { ...m, rated: useful ? "up" : "down" } : m)));
    await api("/api/assistant", { method: "POST", body: JSON.stringify({ type: "feedback", id: message.eventId, useful }) }, false).catch(() => null);
  }

  const go = (path: string) => {
    const href = `/admin/${path}`;
    startNavigation(href);
    router.push(href);
    close();
  };
  const fresh = () => {
    setMessages([]);
    setConsent(null);
    setDraft("");
    field.current?.focus();
  };

  const phases = consulting
    ? [t("Leyendo tu pregunta"), t("Revisando tus números"), t("Comparando con buenas prácticas"), t("Preparando tus recomendaciones")]
    : [t("Leyendo tu pregunta"), t("Buscando en la guía de CALA"), t("Preparando la respuesta"), t("Sigo en ello, un momento más")];
  const disabled = busy || !online || Boolean(blockedUntil) || outOfQuestions;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale === "es" ? "es-MX" : "en-US", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

  let note: ReactNode = null;
  if (!online) note = t("Sin conexión: el asistente vuelve cuando regrese internet.");
  else if (blockedUntil) note = t("El asistente está en pausa para tu cuenta hasta el {date}.", { date: when(blockedUntil) });
  else if (outOfQuestions) note = t("Ya usaste tus preguntas de hoy. Mañana se renuevan; Soporte sigue disponible.");

  return (
    <dialog
      ref={dialog}
      className={`ai-sheet${mobile ? " ai-sheet-phone" : ""}${closing ? " ai-closing" : ""}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="ai-shell">
        <header className="ai-head">
          {mobile && <span className="ai-grip" aria-hidden="true" />}
          <AgentMark state={markState} size={mobile ? 34 : 38} />
          <div className="ai-head-title">
            <h2 id={titleId}>{t("Asistente de CALA")}</h2>
            <small aria-live="polite">
              {busy
                ? t("Pensando…")
                : status?.guide
                  ? t("Respondiendo con la guía")
                  : typeof status?.remaining === "number"
                    ? t("{count} preguntas disponibles hoy", { count: status.remaining })
                    : t("Dudas sobre cómo usar CALA")}
            </small>
          </div>
          {messages.length > 0 && (
            <button className="icon-button" onClick={fresh} aria-label={t("Nueva conversación")} title={t("Nueva conversación")} disabled={busy}>
              <Icon name="plus" />
            </button>
          )}
          <button className="icon-button" onClick={close} aria-label={t("Cerrar")}>
            <Icon name="close" />
          </button>
        </header>

        <div className="ai-body" role="log" aria-live="polite" aria-busy={busy}>
          {messages.length === 0 && (
            <section className="ai-welcome">
              <AgentMark state={markState} size={mobile ? 64 : 76} />
              <h3>
                {greeting}
                {firstName ? `, ${firstName}` : ""}.
              </h3>
              <p>{t("Pregúntame cómo hacer algo en CALA o cómo vender más. Solo reviso los números de tu negocio si me das permiso, y nunca los datos de tus huéspedes.")}</p>
              {screen && <span className="ai-context">{t("Estás en {screen}", { screen })}</span>}
              <button className="ai-consult" onClick={() => void send(t("¿Cómo puedo vender más y qué me falta configurar?"))} disabled={disabled}>
                <span className="ai-consult-icon" aria-hidden="true">
                  <Icon name="trend-up" size={18} />
                </span>
                <span>
                  <strong>{t("Analiza mi negocio")}</strong>
                  <small>{t("Qué mejorar para vender más y qué te falta configurar")}</small>
                </span>
                <Icon name="chevron-right" size={16} />
              </button>
              <div className="ai-suggestions">
                {suggestions.map((s, i) => (
                  <button key={s} style={{ "--i": i } as React.CSSProperties} onClick={() => void send(s)} disabled={disabled}>
                    <span>{s}</span>
                    <Icon name="chevron-right" size={16} />
                  </button>
                ))}
              </div>
            </section>
          )}

          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className={`ai-msg ai-user${m.fresh ? " ai-fresh" : ""}`}>
                <p data-no-translate="">{m.text}</p>
              </div>
            ) : (
              <article key={m.id} className={`ai-msg ai-answer${m.fresh ? " ai-fresh" : ""}`} data-mode={m.mode}>
                <div className="ai-answer-text" data-no-translate="">
                  <span className="sr-only">{m.text}</span>
                  <div aria-hidden="true">
                    <RichText text={m.text} animate={Boolean(m.fresh)} />
                  </div>
                </div>
                {m.mode === "guide" && <span className="ai-tag">{t("De la guía de CALA")}</span>}
                {m.mode === "consent" && m.question && (
                  <div className="ai-consent" style={{ "--delay": `${m.fresh ? revealMs(m.text) : 0}ms` } as React.CSSProperties}>
                    <ul>
                      <li>
                        <Icon name="check" size={14} />
                        {t("Ocupación, precios y de dónde vienen tus reservas")}
                      </li>
                      <li>
                        <Icon name="check" size={14} />
                        {t("Lo que te falta configurar en CALA")}
                      </li>
                      <li>
                        <Icon name="shield" size={14} />
                        {t("Nunca nombres ni datos de tus huéspedes; no se guarda")}
                      </li>
                    </ul>
                    {m.choice ? (
                      <small className="ai-consent-done">{m.choice === "account" ? t("Diste permiso para esta conversación.") : t("Elegiste consejos generales.")}</small>
                    ) : (
                      <div className="ai-consent-actions">
                        {mayAnalyze ? (
                          <button className="ai-consent-yes" disabled={disabled} onClick={() => void send(m.question!, { choice: "account", label: t("Sí, analiza mi cuenta") })}>
                            {t("Sí, analiza mi cuenta")}
                          </button>
                        ) : (
                          <small>{t("Solo el dueño, administración o gerencia pueden pedir el análisis de la cuenta.")}</small>
                        )}
                        <button className="ai-consent-no" disabled={disabled} onClick={() => void send(m.question!, { choice: "general", label: t("Solo consejos generales") })}>
                          {t("Solo consejos generales")}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {m.warning && (
                  <p className="ai-warning">
                    <Icon name="shield" size={15} />
                    {t("Aviso {count} de {max}: al llegar al límite el asistente se pausa.", { count: m.warning.strikes, max: m.warning.max })}
                  </p>
                )}
                {(m.sources?.length || (m.eventId && (m.mode === "ai" || m.mode === "guide"))) && (
                  <footer className="ai-answer-foot" style={{ "--delay": `${m.fresh ? revealMs(m.text) : 0}ms` } as React.CSSProperties}>
                    {m.sources?.map((s) => (
                      <button key={s.path} className="ai-source" onClick={() => go(s.path)}>
                        {s.title}
                        <Icon name="chevron-right" size={14} />
                      </button>
                    ))}
                    {m.eventId && (m.mode === "ai" || m.mode === "guide") && (
                      <span className="ai-rate" role="group" aria-label={t("¿Te sirvió?")}>
                        {m.rated ? (
                          <small>{t("Gracias por decirnos")}</small>
                        ) : (
                          <>
                            <small>{t("¿Te sirvió?")}</small>
                            <button onClick={() => void rate(m, true)}>{t("Sí")}</button>
                            <button onClick={() => void rate(m, false)}>{t("No")}</button>
                          </>
                        )}
                      </span>
                    )}
                  </footer>
                )}
              </article>
            ),
          )}

          {busy && (
            <div className="ai-thinking" role="status">
              <AgentMark state="thinking" size={26} />
              <span key={phase} className="ai-phase">
                {phases[phase]}
              </span>
              <span className="ai-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </div>
          )}
          <div ref={end} />
        </div>

        <footer className="ai-composer">
          {note && <p className="ai-note">{note}</p>}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              ref={field}
              rows={1}
              value={draft}
              maxLength={MAX}
              enterKeyHint="send"
              disabled={Boolean(blockedUntil) || outOfQuestions}
              placeholder={t("Escribe tu duda sobre CALA…")}
              aria-label={t("Tu pregunta")}
              onChange={(event) => {
                setDraft(event.target.value);
                const el = event.target;
                el.style.height = "auto";
                el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send(draft);
                }
              }}
            />
            <button className="ai-send" type="submit" disabled={disabled || draft.trim().length < 2} aria-label={t("Enviar")}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </form>
          <div className="ai-foot">
            <small>
              {consent === "account"
                ? t("Respuestas con IA a partir de la guía y de tus números. Puede equivocarse: revisa antes de cambiar algo importante.")
                : t("Respuestas con IA a partir de la guía. Puede equivocarse: revisa antes de cambiar algo importante.")}
            </small>
          </div>
          {draft.length > MAX - 100 && <small className="ai-count">{MAX - draft.length}</small>}
        </footer>
      </div>
    </dialog>
  );
}
