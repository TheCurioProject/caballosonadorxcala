import { getCloudflareContext } from "@opennextjs/cloudflare";
import { z } from "zod";
import { DomainError } from "@/cala/domain/shared/errors";

/**
 * Translates guest e-mail templates between Spanish and English with
 * Cloudflare Workers AI (binding "AI" in wrangler.jsonc; included in the
 * Workers plan, a translation only runs when a template is saved).
 * Variables ({{guest_first_name}}…) and links must come back untouched: the
 * result is rejected otherwise, so a template never goes out broken.
 *
 * Outside Workers (next dev) it uses the REST API when CLOUDFLARE_ACCOUNT_ID
 * and CLOUDFLARE_AI_TOKEN (a token with "Workers AI: Read") are set.
 */
export type TemplateText = { name: string; subject: string; body: string; buttons: string[] };

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const LANGUAGES: Record<string, string> = { es: "Spanish (Mexico)", en: "English" };
/** The language a template is automatically translated to, if any. */
export const translationLocale = (locale: string) => (locale === "es" ? "en" : locale === "en" ? "es" : null);

const Output = z.object({
  name: z.string(),
  subject: z.string(),
  body: z.string(),
  buttons: z.array(z.string()),
});
const schema = {
  type: "object",
  properties: {
    name: { type: "string" },
    subject: { type: "string" },
    body: { type: "string" },
    buttons: { type: "array", items: { type: "string" } },
  },
  required: ["name", "subject", "body", "buttons"],
};

type AiBinding = { run: (model: string, input: unknown) => Promise<unknown> };

function binding(): AiBinding | null {
  try {
    return (getCloudflareContext().env as { AI?: AiBinding }).AI ?? null;
  } catch {
    return null;
  }
}

async function run(input: unknown): Promise<unknown> {
  const ai = binding();
  if (ai) return ai.run(MODEL, input);
  const account = process.env.CLOUDFLARE_ACCOUNT_ID,
    token = process.env.CLOUDFLARE_AI_TOKEN;
  if (!account || !token)
    throw new DomainError(
      "TRANSLATION_NOT_READY",
      "La traducción automática funciona en el sitio publicado (Workers AI). En local configura CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_AI_TOKEN.",
      503,
    );
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await r.json().catch(() => ({}))) as { result?: unknown };
  if (!r.ok) throw new Error(`Workers AI ${r.status}`);
  return data.result;
}

const tokens = (text: string) =>
  [...text.matchAll(/\{\{\s*[^{}]+?\s*\}\}|https?:\/\/[^\s)<>"]+|mailto:[^\s)<>"]+/g)]
    .map((m) => m[0].replace(/\s+/g, "").replace(/[.,;:!?»]+$/, ""))
    .sort();

export async function translateTemplate(input: TemplateText, from: string, to: string): Promise<TemplateText> {
  let raw: unknown;
  try {
    raw = await run({
      messages: [
        {
          role: "system",
          content:
            "You translate e-mail templates that a small boutique hotel sends to its guests. " +
            "Translate every field into natural, warm, hospitable language, keeping the tone and the line breaks (blank lines separate paragraphs). " +
            "Copy exactly, never translating or changing them: placeholders in double braces such as {{guest_first_name}}, URLs, e-mail addresses, phone numbers, times, prices and proper names (the hotel, rooms, places). " +
            "Return the buttons in the same order and count as given. Answer only with the JSON object.",
        },
        { role: "user", content: `Translate from ${LANGUAGES[from]} to ${LANGUAGES[to]}.\n\n${JSON.stringify(input)}` },
      ],
      response_format: { type: "json_schema", json_schema: schema },
      max_tokens: 4096,
      temperature: 0.2,
    });
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError(
      "TRANSLATION_FAILED",
      "No se pudo traducir la plantilla ahora. Inténtalo de nuevo en unos minutos.",
      502,
    );
  }
  let value = (raw as { response?: unknown } | null)?.response;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value.slice(value.indexOf("{"), value.lastIndexOf("}") + 1));
    } catch {
      value = null;
    }
  }
  const parsed = Output.safeParse(value);
  if (!parsed.success)
    throw new DomainError("TRANSLATION_FAILED", "No se pudo traducir la plantilla. Inténtalo de nuevo.", 502);
  const out = parsed.data;
  const result: TemplateText = {
    name: out.name.trim().slice(0, 160) || input.name,
    subject: out.subject.trim().slice(0, 200),
    body: out.body.trim().slice(0, 10000),
    buttons: input.buttons.map((b, i) => (out.buttons[i] ?? b).trim().slice(0, 60) || b),
  };
  const same = (a: string, b: string) => tokens(a).join("\n") === tokens(b).join("\n");
  if (!result.body || !same(input.body, result.body) || !same(input.subject, result.subject))
    throw new DomainError(
      "TRANSLATION_FAILED",
      "La traducción cambió alguna variable o enlace. Guarda de nuevo para reintentar.",
      502,
    );
  return result;
}
