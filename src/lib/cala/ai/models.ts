/**
 * The models CALA may use (Cloudflare Workers AI) and what each costs.
 * Cloudflare bills "neurons": 10,000 a day are free on every plan; Workers
 * Paid charges the rest at US$0.011 per 1,000. Rates per million tokens, as
 * published at developers.cloudflare.com/workers-ai/platform/pricing
 * (read 2026-12-06). Qwen3 30B was dropped: Cloudflare retired it on 2026-11-20. The team picks one in "Salud de IA"; nothing else runs.
 */
export type AiModel = {
  id: string;
  name: string;
  maker: string;
  /** Neurons per million input / output tokens. */
  input: number;
  output: number;
  /** How the request is written: chat messages, or the Responses format. */
  format: "chat" | "responses";
  /** Only with Workers Paid (Cloudflare refuses it on the free plan). */
  paid?: boolean;
  /** Reasons before answering unless told not to; left on, it spends the whole answer budget thinking. */
  thinks?: boolean;
  note: string;
};

export const AI_MODELS: AiModel[] = [
  { id: "@cf/google/gemma-4-26b-a4b-it", name: "Gemma 4 26B", maker: "Google", input: 9091, output: 27273, format: "chat", thinks: true, note: "Barato y bueno en español." },
  { id: "@cf/meta/llama-4-scout-17b-16e-instruct", name: "Llama 4 Scout", maker: "Meta", input: 24545, output: 77273, format: "chat", note: "El Llama más reciente." },
  { id: "@cf/mistralai/mistral-small-3.1-24b-instruct", name: "Mistral Small 3.1", maker: "Mistral", input: 31876, output: 50488, format: "chat", note: "Sigue bien las reglas." },
  { id: "@cf/zai-org/glm-4.7-flash", name: "GLM 4.7 Flash", maker: "Z.ai", input: 5500, output: 36400, format: "chat", thinks: true, note: "Rápido y barato." },
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", name: "Llama 3.3 70B", maker: "Meta", input: 26668, output: 204805, format: "chat", note: "Grande; respuestas caras." },
  { id: "@cf/openai/gpt-oss-120b", name: "gpt-oss 120B", maker: "OpenAI", input: 31818, output: 68182, format: "responses", note: "Modelo abierto de OpenAI." },
  { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash", maker: "DeepSeek", input: 27273, output: 109091, format: "chat", paid: true, note: "Solo con Workers de pago." },
];

export const DEFAULT_MODEL = AI_MODELS[0].id;
/** Free every day on any Workers plan. */
export const FREE_NEURONS = 10_000;
/** US dollars per 1,000 neurons above the free ones (Workers Paid). */
export const USD_PER_KILO_NEURON = 0.011;

export const modelOf = (id: string | null | undefined) => AI_MODELS.find((m) => m.id === id) ?? null;

export function neuronsFor(model: AiModel, inputTokens: number, outputTokens: number) {
  return Math.ceil((inputTokens * model.input + outputTokens * model.output) / 1_000_000);
}

/** What a day's neurons cost in dollars (the first 10,000 are free). */
export const dollarsFor = (neurons: number) => (Math.max(0, neurons - FREE_NEURONS) * USD_PER_KILO_NEURON) / 1000;
/** Neurons a daily budget in dollars buys, free ones included. */
export const neuronsForDollars = (usd: number) => FREE_NEURONS + Math.round((usd / USD_PER_KILO_NEURON) * 1000);
