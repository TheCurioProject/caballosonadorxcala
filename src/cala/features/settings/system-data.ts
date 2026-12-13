"use client";
import { useCallback, useEffect, useState } from "react";
import { api, useWorkspace } from "@/cala/features/workspace/context";

/**
 * Data of Ajustes → Sistema (Salud de IA), read from /api/cala/ai-health. The
 * same small helpers the standalone CALA's team panel uses, so its screens
 * come over almost unchanged.
 */
export function readView<T>(view: string, args: Record<string, string> = {}) {
  const query = new URLSearchParams({ view, ...Object.fromEntries(Object.entries(args).filter(([, v]) => v)) });
  return api<T>(`/api/ai-health?${query}`, undefined, { kind: "load" });
}

/** One view, read again when its arguments change or on demand. */
export function useView<T>(view: string, args: Record<string, string> = {}) {
  const key = JSON.stringify([view, args]);
  const [state, setState] = useState<{ key: string; data: T | null; error: string }>({ key: "", data: null, error: "" });
  const load = useCallback(async () => {
    const [name, values] = JSON.parse(key) as [string, Record<string, string>];
    try {
      const data = await readView<T>(name, values);
      setState({ key, data, error: "" });
    } catch (e) {
      setState((s) => ({ key, data: s.key === key ? s.data : null, error: e instanceof Error ? e.message : "No se pudo leer." }));
    }
  }, [key]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);
  return { data: state.key === key ? state.data : null, error: state.key === key ? state.error : "", reload: load };
}

/** Does something, says how it went and refreshes what is on screen. */
export function useAct(reload?: () => Promise<void>) {
  const { notify } = useWorkspace();
  const [busy, setBusy] = useState("");
  const act = useCallback(
    async <T = { ok: true },>(command: Record<string, unknown>, done: string | ((result: T) => string), label = "Guardando…") => {
      setBusy(String(command.type));
      try {
        const result = await api<T>("/api/ai-health", { method: "POST", body: JSON.stringify(command), signal: AbortSignal.timeout(60000) }, { kind: "save", label });
        notify(typeof done === "string" ? done : done(result), "success");
        await reload?.();
        return true;
      } catch (e) {
        notify(e instanceof Error ? e.message : "No se pudo completar la operación.", "error");
        return false;
      } finally {
        setBusy("");
      }
    },
    [notify, reload],
  );
  return { act, busy };
}

export const moment = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "nunca";
/** The upkeep runs every 15 minutes: 45 without a beat is a stopped cron. */
export const cronAlive = (beat: string | undefined) => Boolean(beat && Date.now() - Date.parse(beat) < 45 * 60_000);
