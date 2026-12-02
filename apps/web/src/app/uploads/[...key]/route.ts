import { parseRange } from "@/lib/http-range";
import { logger } from "@/lib/logger";
import { storage } from "@/lib/storage";
import { emailCopy, needsEmailCopy } from "@/server/media";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
};

const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" },
  });

export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key: parts } = await params;
  let key: string;
  let file: Awaited<ReturnType<typeof storage.get>>;
  try {
    key = parts.map((p) => decodeURIComponent(p)).join("/");
    if (!key || key.includes("..") || key.includes("\0")) return notFound();
    // `?format=email`: a PNG/JPEG copy of WebP/AVIF images, for newsletters.
    if (needsEmailCopy(key) && new URL(req.url).searchParams.get("format") === "email") {
      // A copy that can't be made doesn't break the email: the original goes out instead.
      const copy = await emailCopy(key).catch((err) => {
        logger.warn({ err, key }, "email image copy failed; serving the original");
        return undefined;
      });
      if (copy) key = copy.key;
      file = copy === undefined ? await storage.get(key) : copy ? { body: copy.body } : null;
    } else file = await storage.get(key);
  } catch {
    return notFound();
  }
  if (!file) return notFound();
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  const type = TYPES[ext] ?? file.contentType ?? "application/octet-stream";
  const headers: Record<string, string> = {
    "Content-Type": type,
    "Content-Length": String(file.body.length),
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
  };
  // SVGs can carry scripts: neutralize them when opened directly.
  if (ext === "svg")
    headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  // Byte ranges: Safari won't play a <video> whose server ignores them.
  const range = req.headers.get("range");
  if (range) {
    const r = parseRange(range, file.body.length);
    if (r === "invalid") {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${file.body.length}`, "Accept-Ranges": "bytes" },
      });
    }
    if (r) {
      const part = file.body.subarray(r.start, r.end + 1);
      return new Response(new Uint8Array(part), {
        status: 206,
        headers: {
          ...headers,
          "Content-Length": String(part.length),
          "Content-Range": `bytes ${r.start}-${r.end}/${file.body.length}`,
        },
      });
    }
  }
  return new Response(new Uint8Array(file.body), { headers });
}
