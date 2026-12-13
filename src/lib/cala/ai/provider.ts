import { getCloudflareContext } from "@opennextjs/cloudflare";
import { modelOf, neuronsFor, type AiModel } from "./models";
import type { ChatMessage } from "./prompt";

/**
 * One call to a model of Cloudflare Workers AI. On Cloudflare the Worker's `AI`
 * binding (wrangler.jsonc) answers: no key, no extra request out.
 * Elsewhere (a developer's machine, the model test) the same models answer
 * through Cloudflare's API with CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_TOKEN.
 */
type Binding = { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
function binding(): Binding | null {
  try {
    return (getCloudflareContext().env as { AI?: Binding }).AI ?? null;
  } catch {
    return null;
  }
}
const rest = () => {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_AI_TOKEN;
  return account && token ? { account, token } : null;
};

/** Whether any model can answer here. Never says how. */
export const aiConfigured = () => Boolean(binding() || rest());

export class ModelError extends Error {
  constructor(public code: "not_configured" | "unknown_model" | "timeout" | "quota" | "refused" | "denied" | "empty" | "provider", detail = "") {
    super(detail || code);
  }
}

export type ModelAnswer = { text: string; inputTokens: number; outputTokens: number; neurons: number; ms: number; model: string };

function input(model: AiModel, messages: ChatMessage[], maxTokens: number) {
  if (model.format === "responses") {
    const system = messages.find((m) => m.role === "system")?.content ?? "";
    return {
      instructions: system,
      input: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
      max_output_tokens: maxTokens,
      reasoning: { effort: "low" },
    };
  }
  const body = { messages, max_tokens: maxTokens, temperature: 0.2 };
  return model.thinks ? { ...body, chat_template_kwargs: { enable_thinking: false } } : body;
}

type Raw = {
  response?: unknown;
  output_text?: unknown;
  choices?: { message?: { content?: unknown } }[];
  output?: { type?: string; content?: { type?: string; text?: unknown }[] }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
};

/** Models answer in a few shapes; the text and the counts are taken from any. */
export function readAnswer(raw: unknown) {
  const r = (raw ?? {}) as Raw;
  const text =
    typeof r.response === "string"
      ? r.response
      : typeof r.output_text === "string"
        ? r.output_text
        : typeof r.choices?.[0]?.message?.content === "string"
          ? (r.choices[0].message!.content as string)
          : (r.output ?? [])
              .filter((o) => o.type !== "reasoning")
              .flatMap((o) => o.content ?? [])
              .map((c) => (typeof c.text === "string" ? c.text : ""))
              .join("");
  return {
    text: text.trim(),
    inputTokens: Number(r.usage?.prompt_tokens ?? r.usage?.input_tokens ?? 0) || 0,
    outputTokens: Number(r.usage?.completion_tokens ?? r.usage?.output_tokens ?? 0) || 0,
  };
}

function classify(error: unknown): ModelError {
  if (error instanceof ModelError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/neuron|daily (free )?allocation|quota|limit exceeded|429|capacity/i.test(message)) return new ModelError("quota", message.slice(0, 120));
  if (/timed? ?out|abort/i.test(message)) return new ModelError("timeout", message.slice(0, 120));
  // The key exists but lacks the Workers AI permission (or was revoked).
  if (/^40[13]\b|authentication|unauthori[sz]ed|forbidden/i.test(message)) return new ModelError("denied", message.slice(0, 120));
  return new ModelError("provider", message.slice(0, 120));
}

export async function runModel(modelId: string, messages: ChatMessage[], options: { maxTokens: number; timeoutMs?: number }): Promise<ModelAnswer> {
  const model = modelOf(modelId);
  if (!model) throw new ModelError("unknown_model", modelId);
  const ai = binding();
  const api = rest();
  if (!ai && !api) throw new ModelError("not_configured");
  const body = input(model, messages, options.maxTokens);
  const started = Date.now();
  const timeout = options.timeoutMs ?? 20000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = ai
      ? ai.run(model.id, body)
      : fetch(`https://api.cloudflare.com/client/v4/accounts/${api!.account}/ai/run/${model.id}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${api!.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeout),
        }).then(async (response) => {
          const json = (await response.json().catch(() => ({}))) as { result?: unknown; errors?: { message?: string }[] };
          if (!response.ok) throw new Error(`${response.status} ${json.errors?.[0]?.message ?? ""}`);
          return json.result;
        });
    const raw = await Promise.race([
      call,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ModelError("timeout")), timeout);
      }),
    ]);
    const answer = readAnswer(raw);
    if (!answer.text) throw new ModelError("empty");
    // Without counts from the model, an estimate from the length (about 3.5 characters a token).
    const inputTokens = answer.inputTokens || Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 3.5);
    const outputTokens = answer.outputTokens || Math.ceil(answer.text.length / 3.5);
    return { text: answer.text, inputTokens, outputTokens, neurons: neuronsFor(model, inputTokens, outputTokens), ms: Date.now() - started, model: model.id };
  } catch (error) {
    throw classify(error);
  } finally {
    clearTimeout(timer);
  }
}
