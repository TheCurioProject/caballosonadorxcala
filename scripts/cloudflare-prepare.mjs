// Prepara archivos que el Worker de Cloudflare necesita antes de compilar.
//
// yoga-layout (motor de maquetación de @react-pdf, usado en las facturas PDF)
// trae su WebAssembly como texto base64 y lo compila al vuelo. Cloudflare
// Workers prohíbe compilar WebAssembly en tiempo de ejecución, así que aquí lo
// extraemos a cloudflare/yoga.wasm: wrangler lo sube ya precompilado y
// cloudflare/worker.ts se lo entrega a yoga cuando lo pide.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = join(dirname(new URL(import.meta.url).pathname), "..");
// La entrada del paquete es dist/src/index.js → la raíz está tres niveles arriba.
const yogaDir = join(dirname(require.resolve("yoga-layout", { paths: [join(root, "node_modules/@react-pdf/layout")] })), "../..");
const source = readFileSync(join(yogaDir, "dist/binaries/yoga-wasm-base64-esm.js"), "utf8");
const match = source.match(/data:application\/octet-stream;base64,([A-Za-z0-9+/=]+)/);
if (!match) throw new Error("No encontré el WebAssembly de yoga-layout; revisa su versión.");
const wasm = Buffer.from(match[1], "base64");
if (wasm.subarray(0, 4).toString("hex") !== "0061736d") throw new Error("El WebAssembly de yoga-layout no es válido.");
writeFileSync(join(root, "cloudflare/yoga.wasm"), wasm);
writeFileSync(
  join(root, "cloudflare/yoga.generated.ts"),
  `// Generado por scripts/cloudflare-prepare.mjs; no editar.\nexport const YOGA_WASM_BYTES = ${wasm.length};\n`,
);
console.log(`cloudflare/yoga.wasm listo (${wasm.length} bytes).`);
