import { assetSizes, type Ctx } from "@featherlog/core";
import { storageKeyFromUrl } from "@/lib/storage";

/** GIFs go out as they are; above this size many inboxes load them slowly or clip the email. */
export const HEAVY_GIF_BYTES = 3 * 1024 * 1024;

export type HeavyImage = { url: string; bytes: number };

/** Image URLs of a Markdown text (`![alt](url)` and `<img src>`). */
export function imageUrls(md: string): string[] {
  const urls = [
    ...md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g),
    ...md.matchAll(/<img[^>]*\ssrc="([^"]+)"/g),
  ].map((m) => m[1]!);
  return [...new Set(urls)];
}

/** Our own GIFs over 3 MB in these texts (the newsletter's translations), to warn before sending. */
export async function heavyGifs(ctx: Ctx, markdowns: string[]): Promise<HeavyImage[]> {
  const byKey = new Map<string, string>();
  for (const url of markdowns.flatMap(imageUrls)) {
    const key = storageKeyFromUrl(url);
    if (key && /\.gif$/i.test(key)) byKey.set(key, url);
  }
  const sizes = await assetSizes(ctx, [...byKey.keys()]);
  return [...byKey]
    .filter(([key]) => (sizes.get(key) ?? 0) > HEAVY_GIF_BYTES)
    .map(([key, url]) => ({ url, bytes: sizes.get(key)! }));
}

/** The warning integrations get with a newsletter (MCP and REST), or none. */
export async function newsletterWarnings(
  ctx: Ctx,
  nl: { translations: Record<string, { contentMd: string }> },
): Promise<{ warnings?: string[] }> {
  const heavy = await heavyGifs(
    ctx,
    Object.values(nl.translations).map((t) => t.contentMd),
  );
  if (!heavy.length) return {};
  return {
    warnings: heavy.map(
      (h) =>
        `GIF over 3 MB (${Math.round((h.bytes / 1024 / 1024) * 10) / 10} MB): ${h.url}. It goes out as it is; consider a lighter GIF, a still image or a link to the post.`,
    ),
  };
}
