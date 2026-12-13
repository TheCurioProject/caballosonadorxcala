import { serviceRpc } from "../service-rpc";
import { throttle } from "../throttle";
import { checkModel } from "./assistant";
import { learnOnce } from "./playbook";

/**
 * The assistant looks after itself, from the cron every 15 minutes:
 *
 *   - forgets traces older than 30 days, ends questions left half way and
 *     lifts blocks that are over (pms_service_ai_maintenance);
 *   - once an hour asks the model one tiny question (a few neurons a day);
 *   - once an hour reads one public page that is due (each once a week) and
 *     learns new good practices for the consultant (playbook.ts);
 *   - tells owners and administrators (CALA notification: bell + push) when
 *     something needs a person: the model does not answer, many errors or
 *     tricks in an hour, the day's budget nearly spent. Each alert at most
 *     every few hours.
 *
 * When the model fails or the budget runs out, the team is never left
 * without an answer: the guide answers instead (assistant.ts).
 */
type Stats = {
  enabled: boolean;
  model: string;
  budget: number;
  spent: number;
  saveAt: number;
  checkAt: string | null;
  checkOk: boolean | null;
  errorsHour: number;
  answersHour: number;
  flagsHour: number;
  blockedNow: number;
};

/** True the first time in `hours`: the rest of that time it stays quiet. */
async function once(kind: string, hours: number) {
  try {
    await throttle([{ key: `ai-alert:${kind}`, max: 1, seconds: hours * 3600 }]);
    return true;
  } catch {
    return false;
  }
}

export async function aiCron() {
  const stats = await serviceRpc<Stats>("pms_service_ai_maintenance");
  const minute = new Date().getUTCMinutes();
  let check: Awaited<ReturnType<typeof checkModel>> | null = null;
  // Once an hour (the quarter that starts it), or when there was never a check.
  if (stats.enabled && (minute < 15 || !stats.checkAt)) check = await checkModel().catch(() => null);
  // Learning waits for a healthy model, and stays within the saving point of the budget.
  const learned = stats.enabled && minute < 15 && check?.ok !== false ? await learnOnce().catch((e: Error) => ({ error: e.message })) : null;
  const alerts: [string, number, string, string][] = [];
  if (check && !check.ok)
    alerts.push(["check", 6, "El asistente de IA no responde", `La prueba al modelo falló (${check.reason ?? "sin detalle"}). Mientras tanto, el asistente responde con la guía.`]);
  if (stats.errorsHour >= 5)
    alerts.push(["errors", 3, "Errores del asistente de IA", `${stats.errorsHour} preguntas terminaron con error en la última hora.`]);
  if (stats.flagsHour >= 10)
    alerts.push(["flags", 3, "Intentos de engañar al asistente", `${stats.flagsHour} mensajes sospechosos en la última hora. ${stats.blockedNow} personas en pausa ahora.`]);
  if (stats.budget > 0 && stats.spent >= (stats.budget * stats.saveAt) / 100)
    alerts.push(["budget", 12, "Presupuesto diario de IA casi agotado", `Van ${stats.spent.toLocaleString("es-MX")} de ${stats.budget.toLocaleString("es-MX")} neuronas hoy: las respuestas son más cortas y al llegar al tope responde la guía.`]);
  let sent = 0;
  for (const [kind, hours, subject, detail] of alerts)
    if (await once(kind, hours)) {
      await serviceRpc("pms_service_ai_alert", { alert_kind: kind, title: `Salud de IA · ${subject}`, body: detail }).catch(() => null);
      sent++;
    }
  return { spent: stats.spent, budget: stats.budget, check: check?.ok ?? null, learned, alerts: sent };
}
