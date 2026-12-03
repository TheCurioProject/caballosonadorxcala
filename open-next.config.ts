// OpenNext → Cloudflare Workers. Cache setup for a small site with ISR and
// on-demand revalidation (revalidatePublicSite → revalidatePath):
//   R2 = page cache, Durable Object = background revalidation queue,
//   D1 = revalidation times for tags/paths.
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";
import d1NextTagCache from "@opennextjs/cloudflare/overrides/tag-cache/d1-next-tag-cache";

export default defineCloudflareConfig({
  incrementalCache: r2IncrementalCache,
  queue: doQueue,
  tagCache: d1NextTagCache,
});
