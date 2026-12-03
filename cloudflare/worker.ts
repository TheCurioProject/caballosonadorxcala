// Worker de producción: el sitio/CALA (OpenNext) + las tareas programadas.
// Las tareas reemplazan a cron-job.org: Cloudflare llama a este worker según
// "triggers.crons" de wrangler.jsonc y aquí se ejecuta la misma ruta protegida
// con CRON_SECRET, dentro del propio worker (sin salir a internet).
// @ts-ignore `.open-next/worker.js` se genera al compilar
import { default as handler } from "../.open-next/worker.js";
// @ts-ignore wrangler importa los .wasm como WebAssembly.Module precompilado
import yogaModule from "./yoga.wasm";
import { YOGA_WASM_BYTES } from "./yoga.generated";

// Facturas PDF: yoga-layout intenta compilar su WebAssembly desde base64, algo
// que Workers no permite. Cuando pide compilar esos bytes exactos, le damos el
// módulo que wrangler ya subió precompilado (ver scripts/cloudflare-prepare.mjs).
const instantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = ((source: unknown, imports?: WebAssembly.Imports) => {
  const size =
    source instanceof ArrayBuffer
      ? source.byteLength
      : ArrayBuffer.isView(source)
        ? source.byteLength
        : -1;
  if (size === YOGA_WASM_BYTES)
    return instantiate(yogaModule as WebAssembly.Module, imports).then(
      (instance) => ({ module: yogaModule as WebAssembly.Module, instance }),
    );
  return instantiate(source as WebAssembly.Module, imports);
}) as typeof WebAssembly.instantiate;

type Env = {
  CRON_SECRET?: string;
  CALA_PUBLIC_ORIGIN?: string;
  CRONS_ACTIVE?: string;
};

const JOBS: Record<string, string[]> = {
  "*/10 * * * *": ["guest-mail", "expire-pending"],
  "*/15 * * * *": ["ical"],
};

export default {
  fetch: handler.fetch,

  async scheduled(event, env, ctx) {
    // Mientras el dominio siga en otro servidor (o cron-job.org siga activo),
    // las tareas se quedan apagadas para no correr dos veces.
    if (env.CRONS_ACTIVE !== "true") return;
    const secret = env.CRON_SECRET?.trim();
    if (!secret) {
      console.error("[cron] CRON_SECRET no está configurado; no se ejecuta nada.");
      return;
    }
    const origin = (env.CALA_PUBLIC_ORIGIN || "https://www.casacaballosonador.com").replace(/\/$/, "");
    for (const job of JOBS[event.cron] ?? []) {
      const request = new Request(`${origin}/api/cron/${job}/`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      ctx.waitUntil(
        Promise.resolve(handler.fetch(request, env, ctx)).then(
          async (res: Response) => {
            const body = (await res.text()).slice(0, 300);
            if (!res.ok) throw new Error(`[cron] ${job} → ${res.status} ${body}`);
            console.log(`[cron] ${job} → ${res.status} ${body}`);
          },
        ),
      );
    }
  },
} satisfies ExportedHandler<Env>;

// @ts-ignore `.open-next/worker.js` se genera al compilar
export { DOQueueHandler } from "../.open-next/worker.js";
