# Mudanza de Vercel a Cloudflare Workers (plan de 5 USD/mes)

El sitio público y CALA pasan a correr en Cloudflare. Supabase, Stripe,
Resend y Cloudinary **no cambian**; el dominio sigue siendo el mismo, solo
cambia a dónde apunta. Cada `git push` a `main` del repo
`caballosonadorxcala` se publica solo (igual que en Vercel).

| Qué | Dónde vive |
|---|---|
| Sitio + CALA | Worker `caballosonador` (OpenNext) |
| Caché de páginas (ISR) | R2 `caballosonador-cache` + D1 `caballosonador-tags` + Durable Object |
| Tareas programadas | Cron Triggers del mismo Worker (reemplazan a cron-job.org) |
| Archivos estáticos (`/_next/static`, imágenes de `public/`) | Workers Assets (gratis, sin gastar CPU) |

Archivos del proyecto: `wrangler.jsonc`, `open-next.config.ts`,
`cloudflare/worker.ts` y `scripts/cloudflare-prepare.mjs`.

---

## Paso 1 — Cuenta y plan

1. Crea la cuenta en <https://dash.cloudflare.com/sign-up>.
2. **Workers & Pages → Plans → Workers Paid (5 USD/mes)**. Hace falta
   para el tamaño del Worker (10 MB), los Durable Objects y la CPU.

## Paso 2 — Crear la caché (una vez, en tu Mac)

```bash
npm run cf:setup
```

Abre el navegador para iniciar sesión en Cloudflare, crea el bucket R2 y la
base D1, y anota el id de D1 en `wrangler.jsonc`. Luego haz commit y push:

```bash
git add wrangler.jsonc && git commit -m "Cloudflare: id de D1" && git push nuevo cala:main
```

> Si R2 pide activarse, entra una vez a **R2** en el panel y acepta (está
> incluido en el plan).

## Paso 3 — Conectar GitHub (publicación automática)

**Workers & Pages → Create → Import a repository** → GitHub →
`TheCurioProject/caballosonadorxcala`.

- **Project name:** `caballosonador` (debe ser igual al `name` de `wrangler.jsonc`)
- **Production branch:** `main`
- **Build command:** `npm run cf:build`
- **Deploy command:** `npx opennextjs-cloudflare deploy -- --keep-vars`
- **Non-production branch deploy command:** `npx opennextjs-cloudflare upload -- --keep-vars`
- **Build variables and secrets** (*Advanced settings*). Son las que la
  compilación necesita para armar las páginas; mismos valores que en Vercel:

  | Variable | Tipo |
  |---|---|
  | `DATA_BACKEND` = `supabase` | texto |
  | `NEXT_PUBLIC_SUPABASE_URL` | texto |
  | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | texto |
  | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | texto |
  | `CALA_ORGANIZATION_ID` | texto |
  | `CALA_DEFAULT_PROPERTY_ID` | texto |
  | `SUPABASE_DATABASE_URL` | secreto |
  | `SUPABASE_SERVICE_ROLE_KEY` | secreto |
  | `CLOUDINARY_URL` | secreto |

Guarda y deja que corra el primer build (5–10 min). Al terminar, el sitio
queda en `https://caballosonador.<tu-cuenta>.workers.dev` (todavía sin los
secretos del paso 4, así que algunas cosas fallarán).

## Paso 4 — Secretos del Worker

```bash
bash deploy/cloudflare/armar-secretos.sh   # crea ~/cala-cloudflare.env y te dice qué falta
open -e ~/cala-cloudflare.env               # pega lo que falte (desde Vercel)
npm run cf:secrets                          # los sube todos al Worker
```

- `CALA_SECRET_KEY` **debe** ser el mismo valor de Vercel (cifra las
  contraseñas SMTP guardadas). Si en Vercel aparece como *Sensitive* y no
  se puede ver, avísame antes de seguir.
- `VAPID_*` iguales a Vercel o los avisos push dejan de llegar.
- Para cambiar un secreto después: edita el archivo y repite
  `npm run cf:secrets`, o usa el panel (**Worker → Settings → Variables and
  Secrets**). No hace falta volver a publicar.

## Paso 5 — Probar en workers.dev (antes de mover el dominio)

En `https://caballosonador.<tu-cuenta>.workers.dev` revisa:

- [ ] Inicio en español e inglés, galería, tours, retiros
- [ ] Buscar fechas y ver disponibilidad / precio
- [ ] Iniciar sesión en `/admin` y abrir el calendario, la bandeja y los precios de CALA
- [ ] Descargar una factura PDF desde CALA
- [ ] Enviar un correo de prueba desde CALA (Resend y, si lo usas, SMTP de Gmail)
- [ ] **No** pagues en esta URL: Stripe regresa al dominio real.

Los errores se ven en **Worker → Observability → Logs** (o con
`npx wrangler tail`).

## Paso 6 — Pasar el dominio a Cloudflare

El DNS hoy está en HostGator. Cloudflare necesita administrarlo:

1. **Add a domain** → `casacaballosonador.com` → plan **Free** (el del
   dominio es gratis; el de Workers ya lo pagas).
2. Cloudflare importa los registros. **Compáralos con HostGator** y añade
   los que falten, sobre todo **MX, SPF/DKIM de Resend (TXT y CNAME) y
   cualquier verificación de Google**. Sin ellos se cae el correo.
3. **Borra** el `A 76.76.21.21` del dominio raíz y el `CNAME www` que apuntan a Vercel.
4. En HostGator, cambia los *nameservers* por los dos que te da Cloudflare.
   Tarda de minutos a unas horas; Cloudflare avisa por correo cuando está activo.
5. **Worker `caballosonador` → Settings → Domains & Routes → Add → Custom
   domain:** `www.casacaballosonador.com` y `casacaballosonador.com`.
6. **SSL/TLS → Overview → Full (strict)**.
7. Para que el dominio sin `www` lleve a `www` (como en Vercel): **Rules →
   Redirect Rules → Create** → *Redirect from root to WWW* (plantilla), 301.

Stripe, Supabase (URLs de inicio de sesión), Resend y los calendarios iCal
de Airbnb/Booking usan el mismo dominio: **no hay que cambiar nada** en ellos.

## Paso 7 — Tareas programadas

Cuando el dominio ya responda desde Cloudflare:

1. En cron-job.org **desactiva** las 3 tareas (guest-mail, ical, expire-pending).
2. En `wrangler.jsonc` cambia `"CRONS_ACTIVE": "false"` a `"true"`, commit y push.

Desde entonces Cloudflare las ejecuta: correos a huéspedes y liberar
reservas web sin pagar cada 10 min, calendarios iCal cada 15 min. Se ven en
**Worker → Settings → Triggers** y en los logs (`[cron] …`).
El workflow manual de GitHub (*Actions → Run workflow*) sigue sirviendo de respaldo.

## Paso 8 — Cerrar Vercel

Cuando todo funcione unos días: Vercel → proyecto → Settings → Domains,
quita el dominio, y borra o deja pausados los proyectos.

---

## Día a día

| Quiero… | Hago… |
|---|---|
| Publicar cambios | `git push nuevo cala:main` (Cloudflare compila y publica solo) |
| Volver a la versión anterior | **Worker → Deployments → … → Rollback** (instantáneo) |
| Ver errores | **Worker → Observability → Logs** o `npx wrangler tail` |
| Cambiar un secreto | `npm run cf:secrets` o el panel |
| Compilar en la Mac para revisar | `npm run cf:build` (necesita Node 22.12+) |

> `npm run cf:deploy` publica desde la Mac, pero mete como respaldo los
> valores de tus `.env` locales (llaves de prueba de Stripe, etc.). Prefiere
> siempre publicar con `git push`.
>
> `npm run cf:preview` (probar el Worker en local) no funciona en esta Mac:
> el motor de Cloudflare pide macOS 13.5 o más nuevo. Usa la URL workers.dev.

## Notas técnicas

- **Base de datos:** en Workers, Prisma usa el adaptador `pg` y su motor
  WebAssembly, con un cliente por petición (`src/lib/prisma.ts`). El cliente
  de Supabase se genera en `node_modules/@cala/site-postgres`. En Cloudflare
  solo corre el modo Supabase (no el MySQL viejo).
- **Hyperdrive (obligatorio):** `pg` directo desde el Worker a Supabase corta
  la conexión ("Connection terminated unexpectedly"), así que la base se usa
  a través de Hyperdrive `caballosonador-db` (session pooler, puerto 5432,
  **caché apagada**). Si cambias la contraseña de la base:
  `npx wrangler hyperdrive update dfbe6c26e5a845c4b6ec0e72e655304b --connection-string="postgres://…"`.
- **Facturas PDF:** `scripts/cloudflare-prepare.mjs` extrae el WebAssembly
  de yoga-layout porque Workers no permite compilarlo al vuelo;
  `cloudflare/worker.ts` se lo entrega ya compilado.
- **Middleware (`src/proxy.ts`):** OpenNext lo marca como *experimental* en
  Cloudflare; por eso el paso 5 incluye iniciar sesión en `/admin`.
- **CPU:** cada petición puede usar hasta 30 s de CPU (`limits.cpu_ms`); el
  plan incluye 30 millones de ms al mes, de sobra para este sitio.
