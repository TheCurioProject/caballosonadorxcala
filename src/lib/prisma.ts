import { PrismaClient } from "@prisma/client";
import { PrismaClient as SupabasePrismaClient } from "@cala/site-postgres";
import { PrismaPg } from "@prisma/adapter-pg";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import pg from "pg";

// Cloudflare Workers (workerd): no native Prisma engine and no sockets shared
// between requests, so each request gets its own client over the `pg` driver
// adapter (WebAssembly query engine). Node (next dev, scripts) keeps the
// native engine and one shared client, exactly as before.
const onWorkers =
  typeof navigator !== "undefined" &&
  navigator.userAgent === "Cloudflare-Workers";

const supabaseUrl = () => {
  const raw = process.env.SUPABASE_DATABASE_URL;
  // Construction is lazy; a missing connection can never silently use the old database.
  const url = new URL(
    raw ||
      "postgresql://unconfigured:unconfigured@127.0.0.1:1/unconfigured?schema=site",
  );
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Error("SUPABASE_DATABASE_URL must be PostgreSQL");
  return url;
};

const workersClient = () => {
  const { env } = getCloudflareContext();
  // Optional Hyperdrive binding (connection pooling at the edge); otherwise the Supabase URL.
  const hyperdrive = (env as { HYPERDRIVE?: { connectionString: string } })
    .HYPERDRIVE;
  const url = hyperdrive
    ? new URL(hyperdrive.connectionString)
    : supabaseUrl();
  // Prisma-only parameters mean nothing to `pg`; models are schema-qualified (@@schema("site")).
  for (const key of [
    "schema",
    "connection_limit",
    "pgbouncer",
    "connect_timeout",
    "sslmode",
  ])
    url.searchParams.delete(key);
  const pool = new pg.Pool({
    connectionString: url.toString(),
    max: 1,
    connectionTimeoutMillis: 15_000,
    // TLS is negotiated by the Workers runtime; the Supabase pooler presents its own CA.
    ssl: hyperdrive ? false : { rejectUnauthorized: false },
  });
  return new SupabasePrismaClient({
    adapter: new PrismaPg(pool),
  }) as unknown as PrismaClient;
};

const perRequest = new WeakMap<object, PrismaClient>();
const currentWorkersClient = () => {
  const { ctx } = getCloudflareContext();
  let client = perRequest.get(ctx);
  if (!client) {
    client = workersClient();
    perRequest.set(ctx, client);
  }
  return client;
};

const prismaClientSingleton = () => {
  if (process.env.DATA_BACKEND === "supabase") {
    const url = supabaseUrl();
    url.searchParams.set("schema", "site");
    url.searchParams.set("connection_limit", "1");
    if (!url.searchParams.has("connect_timeout"))
      url.searchParams.set("connect_timeout", "15");
    // Both generated clients share the existing site model contract. The Supabase client adds only a nullable admin UID.
    return new SupabasePrismaClient({
      datasources: { db: { url: url.toString() } },
    }) as unknown as PrismaClient;
  }
  let raw = process.env.DATABASE_URL;
  if (raw) {
    raw = raw
      .replace(/@https?:\/\//, "@")
      .replace(/@www\./, "@")
      .replace(/\/:(\d+)/, ":$1")
      .replace(/^mariadb:\/\//, "mysql://");
    const url = new URL(raw);
    url.searchParams.delete("connectionLimit");
    url.searchParams.set("connection_limit", "1");
    if (!url.searchParams.has("connect_timeout"))
      url.searchParams.set("connect_timeout", "15");
    return new PrismaClient({ datasources: { db: { url: url.toString() } } });
  }
  return new PrismaClient({});
};
declare global {
  var prismaGlobal: undefined | PrismaClient;
}

const prisma: PrismaClient = onWorkers
  ? new Proxy({} as PrismaClient, {
      get(_target, prop) {
        const client = currentWorkersClient();
        const value = Reflect.get(client, prop, client);
        return typeof value === "function" ? value.bind(client) : value;
      },
    })
  : (globalThis.prismaGlobal ??= prismaClientSingleton());
export default prisma;
