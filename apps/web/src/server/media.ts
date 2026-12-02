import { type Ctx, createAsset } from "@featherlog/core";
import { nanoid } from "nanoid";
import sharp from "sharp";
import { storage } from "@/lib/storage";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ACCEPTED = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);

export class UploadError extends Error {}
/** The file is over the size limit (HTTP 413). */
export class UploadTooLargeError extends UploadError {}
/** The file isn't one of the accepted types (HTTP 415). */
export class UnsupportedMediaError extends UploadError {}

export const formatMb = (bytes: number) => `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;

/**
 * Validates and normalizes an uploaded image: animated GIFs are kept as-is, everything else is
 * converted to WebP (max `maxWidth` px wide, EXIF stripped). Returns the stored asset.
 */
export async function storeImage(
  ctx: Ctx,
  input: { bytes: Buffer; mime: string; folder: string },
  opts: { maxWidth?: number; square?: number; maxBytes?: number } = {},
) {
  if (!ACCEPTED.has(input.mime))
    throw new UploadError("Unsupported image type. Use PNG, JPEG, WebP, GIF or AVIF.");
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
  if (input.bytes.byteLength > maxBytes)
    throw new UploadTooLargeError(`Image is larger than ${formatMb(maxBytes)}.`);

  let body: Buffer;
  let mime: string;
  let ext: string;
  let width: number | undefined;
  let height: number | undefined;
  try {
    // Reading metadata decodes no pixels, so the pixel limit (which long animated GIFs exceed) is lifted here.
    const meta = await sharp(input.bytes, { animated: true, limitInputPixels: false }).metadata();
    if (input.mime === "image/gif" && (meta.pages ?? 1) > 1 && !opts.square) {
      body = input.bytes;
      mime = "image/gif";
      ext = "gif";
      width = meta.width;
      height = meta.pageHeight ?? meta.height;
    } else {
      let pipeline = sharp(input.bytes).rotate();
      pipeline = opts.square
        ? pipeline.resize(opts.square, opts.square, { fit: "cover" })
        : pipeline.resize({ width: opts.maxWidth ?? 2000, withoutEnlargement: true });
      const out = await pipeline.webp({ quality: 85 }).toBuffer({ resolveWithObject: true });
      body = out.data;
      mime = "image/webp";
      ext = "webp";
      width = out.info.width;
      height = out.info.height;
    }
  } catch {
    throw new UploadError("This file doesn't look like a valid image.");
  }
  const key = `${input.folder}/${ctx.workspaceId}/${nanoid(16)}.${ext}`;
  await storage.put(key, body, mime);
  const asset = await createAsset(ctx, {
    storageKey: key,
    mime,
    size: body.byteLength,
    width,
    height,
  });
  return { ...asset, url: storage.url(key) };
}

/** WebP and AVIF uploads that email clients can't show everywhere (Outlook, Gmail's alpha). */
export const needsEmailCopy = (key: string) => /\.(webp|avif)$/i.test(key);

/**
 * An email-safe copy of a stored image: PNG when it has transparency, JPEG otherwise, at most
 * 1200 px wide. Made on first request and kept next to the original (`<key>.png` / `<key>.jpg`).
 */
export async function emailCopy(key: string): Promise<{ key: string; body: Buffer } | null> {
  for (const ext of ["png", "jpg"]) {
    const found = await storage.get(`${key}.${ext}`);
    if (found) return { key: `${key}.${ext}`, body: found.body };
  }
  const original = await storage.get(key);
  if (!original) return null;
  const { ext, mime, body } = await emailSafe(original.body);
  await storage.put(`${key}.${ext}`, body, mime);
  return { key: `${key}.${ext}`, body };
}

/** Largest email copy: some clients clip or skip heavier images. */
export const EMAIL_IMAGE_MAX_BYTES = 1024 * 1024;
export const EMAIL_IMAGE_MAX_WIDTH = 1200;

/**
 * PNG (transparent images) or JPEG (the rest), at most 1200 px wide and under 1 MB: a PNG that
 * stays too heavy goes to 256 colours and then to JPEG on white; a JPEG loses quality, then width.
 */
export async function emailSafe(
  input: Buffer,
): Promise<{ ext: "png" | "jpg"; mime: string; body: Buffer }> {
  const { hasAlpha } = await sharp(input).metadata();
  const resized = (width = EMAIL_IMAGE_MAX_WIDTH) =>
    sharp(input).rotate().resize({ width, withoutEnlargement: true });
  if (hasAlpha) {
    for (const palette of [false, true]) {
      const body = await resized().png({ compressionLevel: 9, palette }).toBuffer();
      if (body.byteLength < EMAIL_IMAGE_MAX_BYTES) return { ext: "png", mime: "image/png", body };
    }
  }
  let body = Buffer.alloc(0);
  for (const [width, quality] of [
    [EMAIL_IMAGE_MAX_WIDTH, 85],
    [EMAIL_IMAGE_MAX_WIDTH, 70],
    [EMAIL_IMAGE_MAX_WIDTH, 55],
    [900, 55],
    [600, 50],
  ] as const) {
    body = await resized(width).flatten({ background: "#ffffff" }).jpeg({ quality }).toBuffer();
    if (body.byteLength < EMAIL_IMAGE_MAX_BYTES) break;
  }
  return { ext: "jpg", mime: "image/jpeg", body };
}

/* ------------------------------------------------------------------ */
/* Generic uploads (images and MP4 videos), typed by content            */
/* ------------------------------------------------------------------ */

export const UPLOAD_TYPES = [
  "image/gif",
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
] as const;
export type UploadType = (typeof UPLOAD_TYPES)[number];

/** ISO-BMFF brands that are MP4 video (not HEIC/AVIF images or QuickTime `.mov`). */
const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "iso7",
  "iso8",
  "iso9",
  "mp41",
  "mp42",
  "mp71",
  "avc1",
  "dash",
  "mmp4",
  "M4V ",
]);

const startsWith = (b: Buffer, sig: number[], offset = 0) =>
  b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
const ascii = (b: Buffer, start: number, end: number) =>
  b.length >= end ? b.toString("latin1", start, end) : "";

/**
 * The file's real type from its first bytes (magic numbers), ignoring whatever the client claims.
 * Returns null for anything else, including SVG, HTML and other text formats.
 */
export function sniffUploadType(b: Buffer): UploadType | null {
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return "image/gif";
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  if (ascii(b, 4, 8) === "ftyp") {
    const size = b.readUInt32BE(0);
    if (size < 16 || size > b.length || size > 4096) return null;
    if (MP4_BRANDS.has(ascii(b, 8, 12))) return "video/mp4";
    // Compatible brands follow the major brand and minor version.
    for (let i = 16; i + 4 <= size; i += 4)
      if (MP4_BRANDS.has(ascii(b, i, i + 4))) return "video/mp4";
  }
  return null;
}

/** Walks ISO-BMFF boxes in `b[start, end)`, calling `fn(type, contentStart, boxEnd)`. */
function walkBoxes(
  b: Buffer,
  start: number,
  end: number,
  fn: (type: string, contentStart: number, boxEnd: number) => boolean | undefined,
) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = b.readUInt32BE(pos);
    let header = 8;
    if (size === 1) {
      if (pos + 16 > end) return;
      const big = b.readBigUInt64BE(pos + 8);
      if (big > BigInt(end - pos)) return;
      size = Number(big);
      header = 16;
    } else if (size === 0) size = end - pos;
    if (size < header || pos + size > end) return;
    if (fn(ascii(b, pos + 4, pos + 8), pos + header, pos + size)) return;
    pos += size;
  }
}

/** Display size of the first video track of an MP4 (from its `tkhd` box), if it can be read. */
export function mp4Dimensions(b: Buffer): { width: number; height: number } | null {
  let found: { width: number; height: number } | null = null;
  walkBoxes(b, 0, b.length, (type, start, end) => {
    if (type !== "moov") return;
    walkBoxes(b, start, end, (t, s, e) => {
      if (t !== "trak") return;
      walkBoxes(b, s, e, (tt, ts, te) => {
        // Width and height are the last 8 bytes of `tkhd`, as 16.16 fixed point.
        if (tt !== "tkhd" || te - ts < 84) return;
        const width = Math.round(b.readUInt32BE(te - 8) / 65536);
        const height = Math.round(b.readUInt32BE(te - 4) / 65536);
        if (width > 0 && height > 0) found = { width, height };
        return true;
      });
      return found !== null;
    });
    return true;
  });
  return found;
}

/**
 * Stores a file uploaded through the API: the type comes from its content (GIF, PNG, JPEG, WebP or
 * MP4), never from the client. MP4 and animated images are kept byte for byte; still images go
 * through the same pipeline as every other upload (WebP, max 2000 px wide, metadata stripped).
 * The stored name is random.
 */
export async function storeUpload(ctx: Ctx, bytes: Buffer, opts: { maxBytes: number }) {
  if (bytes.byteLength > opts.maxBytes)
    throw new UploadTooLargeError(`File is larger than ${formatMb(opts.maxBytes)}.`);
  if (bytes.byteLength === 0) throw new UploadError("The file is empty.");
  const type = sniffUploadType(bytes);
  if (!type)
    throw new UnsupportedMediaError(
      "Unsupported file type. Upload a GIF, PNG, JPEG, WebP image or an MP4 video.",
    );

  if (type === "video/mp4") {
    const dims = mp4Dimensions(bytes);
    const key = `videos/${ctx.workspaceId}/${nanoid(16)}.mp4`;
    await storage.put(key, bytes, type);
    const asset = await createAsset(ctx, {
      storageKey: key,
      mime: type,
      size: bytes.byteLength,
      width: dims?.width,
      height: dims?.height,
    });
    return { ...asset, url: storage.url(key) };
  }

  let animated = false;
  try {
    const meta = await sharp(bytes, { animated: true, limitInputPixels: false }).metadata();
    animated = (meta.pages ?? 1) > 1;
    if (animated && type === "image/webp") {
      // Re-encoding would drop the animation: keep the file as uploaded.
      const key = `images/${ctx.workspaceId}/${nanoid(16)}.webp`;
      await storage.put(key, bytes, type);
      const asset = await createAsset(ctx, {
        storageKey: key,
        mime: type,
        size: bytes.byteLength,
        width: meta.width,
        height: meta.pageHeight ?? meta.height,
      });
      return { ...asset, url: storage.url(key) };
    }
  } catch {
    throw new UploadError("This file doesn't look like a valid image.");
  }
  return storeImage(ctx, { bytes, mime: type, folder: "images" }, { maxBytes: opts.maxBytes });
}
