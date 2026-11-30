import { createApiKey, createWorkspace, newId, revokeApiKey, type Scope } from "@featherlog/core";
import { user } from "@featherlog/db";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseRange } from "@/lib/http-range";
import { mp4Dimensions, sniffUploadType } from "@/server/media";

vi.mock("server-only", () => ({}));
// The API runs against an in-memory Postgres and an in-memory file store.
vi.mock("@/lib/db", async () => {
  const { createTestDb } = await import("@featherlog/db/testing");
  const { db, close } = await createTestDb();
  return { db, closeTestDb: close };
});
vi.mock("@/lib/storage", () => {
  const files = new Map<string, { body: Buffer; contentType: string }>();
  return {
    files,
    storage: {
      put: async (key: string, body: Buffer, contentType: string) => {
        files.set(key, { body, contentType });
      },
      get: async (key: string) => files.get(key) ?? null,
      delete: async (key: string) => {
        files.delete(key);
      },
      url: (key: string) => `https://cdn.test/uploads/${key}`,
    },
  };
});

const { db, closeTestDb } = (await import("@/lib/db")) as unknown as {
  db: import("@featherlog/db").Db;
  closeTestDb: () => Promise<void>;
};
const { files } = (await import("@/lib/storage")) as unknown as {
  files: Map<string, { body: Buffer; contentType: string }>;
};
const { api } = await import("@/server/api/app");

/* ---------- fixtures ---------- */

async function workspace(name: string) {
  const ownerId = newId();
  await db.insert(user).values({ id: ownerId, name: "Owner", email: `${ownerId}@example.com` });
  const ws = await createWorkspace(db, ownerId, { name, defaultLocale: "en" });
  const owner = {
    db,
    workspaceId: ws.id,
    actor: { kind: "user" as const, userId: ownerId, role: "owner" as const },
    via: "panel" as const,
  };
  const key = async (scopes: Scope[]) => createApiKey(owner, { name: "Agent", scopes });
  return { ws, owner, key };
}

/** A 2-frame animated GIF (animated GIFs are stored byte for byte). */
async function animatedGif(width = 32, height = 20) {
  const frame = (r: number) =>
    sharp({ create: { width, height, channels: 3, background: { r, g: 0, b: 0 } } })
      .png()
      .toBuffer();
  return sharp([await frame(255), await frame(0)], { join: { animated: true } })
    .gif()
    .toBuffer();
}

/** A minimal MP4 header: `ftyp` + `moov/trak/tkhd` declaring a 1280×800 track. */
function tinyMp4(width = 1280, height = 800) {
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const ftyp = box("ftyp", Buffer.from("isom\0\0\x02\0isomiso2avc1mp41", "latin1"));
  const tkhd = Buffer.alloc(84); // version 0: 84 bytes of content, width/height at the end
  tkhd.writeUInt32BE(width * 65536, 76);
  tkhd.writeUInt32BE(height * 65536, 80);
  return Buffer.concat([ftyp, box("moov", box("trak", box("tkhd", tkhd)))]);
}

function upload(
  token: string | null,
  file: { bytes: Buffer; name: string; type: string } | null,
  fields: Record<string, string> = {},
) {
  const form = new FormData();
  if (file)
    form.set("file", new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return api.request("/api/v1/uploads", {
    method: "POST",
    body: form,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

let acme: Awaited<ReturnType<typeof workspace>>;
let other: Awaited<ReturnType<typeof workspace>>;
let uploadKey: string;
let gif: Buffer;

beforeAll(async () => {
  acme = await workspace("Acme");
  other = await workspace("Other");
  uploadKey = (await acme.key(["uploads:write"])).secret;
  gif = await animatedGif();
});
afterAll(() => closeTestDb());

/* ---------- tests ---------- */

describe("POST /api/v1/uploads", () => {
  it("uploads a GIF and returns a public URL", async () => {
    const res = await upload(
      uploadKey,
      { bytes: gif, name: "demo.gif", type: "image/gif" },
      { workspace: acme.ws.slug },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toEqual({
      url: expect.stringMatching(
        new RegExp(`^https://cdn\\.test/uploads/images/${acme.ws.id}/[\\w-]{16}\\.gif$`),
      ),
      mimeType: "image/gif",
      bytes: gif.length,
      width: 32,
      height: 20,
    });
    // Stored under a random name, byte for byte, with the right content type.
    const key = body.url.replace("https://cdn.test/uploads/", "");
    expect(key).not.toContain("demo");
    expect(files.get(key)?.contentType).toBe("image/gif");
    expect(files.get(key)?.body.equals(gif)).toBe(true);
  });

  it("works without the workspace field", async () => {
    const res = await upload(uploadKey, { bytes: gif, name: "x.gif", type: "image/gif" });
    expect(res.status).toBe(201);
  });

  it("uploads an MP4 and reads its size", async () => {
    const mp4 = tinyMp4();
    const res = await upload(uploadKey, { bytes: mp4, name: "demo.mp4", type: "video/mp4" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      url: expect.stringMatching(/\/videos\/.+\.mp4$/),
      mimeType: "video/mp4",
      bytes: mp4.length,
      width: 1280,
      height: 800,
    });
  });

  it("converts still images like every other upload", async () => {
    const png = await sharp({
      create: { width: 40, height: 30, channels: 4, background: "#00ff00" },
    })
      .png()
      .toBuffer();
    const res = await upload(uploadKey, { bytes: png, name: "shot.png", type: "image/png" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ mimeType: "image/webp", width: 40, height: 30 });
  });

  it("rejects SVG", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    const res = await upload(uploadKey, { bytes: svg, name: "x.svg", type: "image/svg+xml" });
    expect(res.status).toBe(415);
    expect((await res.json()).error).toMatch(/Unsupported file type/);
  });

  it("rejects HTML disguised as a GIF", async () => {
    const html = Buffer.from("<!doctype html><script>alert(document.cookie)</script>");
    const res = await upload(uploadKey, { bytes: html, name: "demo.gif", type: "image/gif" });
    expect(res.status).toBe(415);
  });

  it("rejects a file whose content doesn't match its GIF magic bytes", async () => {
    const fake = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(200, 0x41)]);
    const res = await upload(uploadKey, { bytes: fake, name: "demo.gif", type: "image/gif" });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/valid image/);
  });

  it("rejects files over 15 MB with 413", async () => {
    const big = Buffer.concat([gif, Buffer.alloc(15 * 1024 * 1024 + 1 - gif.length)]);
    const res = await upload(uploadKey, { bytes: big, name: "big.gif", type: "image/gif" });
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("File is larger than 15 MB.");
  });

  it("requires a file", async () => {
    const res = await upload(uploadKey, null, { workspace: acme.ws.slug });
    expect(res.status).toBe(422);
  });
});

describe("upload auth", () => {
  const file = () => ({ bytes: gif, name: "demo.gif", type: "image/gif" });

  it("rejects requests without a key", async () => {
    const res = await upload(null, file());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/API key/);
  });

  it("rejects a revoked key", async () => {
    const { key, secret } = await acme.key(["uploads:write"]);
    await revokeApiKey(acme.owner, key.id);
    const res = await upload(secret, file());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/revoked/);
  });

  it("rejects a key from another workspace", async () => {
    const otherKey = (await other.key(["uploads:write"])).secret;
    const res = await upload(otherKey, file(), { workspace: acme.ws.slug });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/another workspace/);
  });

  it("rejects a key without an upload scope", async () => {
    const readOnly = (await acme.key(["posts:read"])).secret;
    const res = await upload(readOnly, file());
    expect(res.status).toBe(403);
  });

  it("accepts assets:write keys too", async () => {
    const assets = (await acme.key(["assets:write"])).secret;
    expect((await upload(assets, file())).status).toBe(201);
  });

  it("limits uploads per key per hour", async () => {
    const { secret } = await acme.key(["uploads:write"]);
    const tiny = { bytes: Buffer.from("not an image"), name: "x.txt", type: "text/plain" };
    for (let i = 0; i < 60; i++) expect((await upload(secret, tiny)).status).toBe(415);
    const res = await upload(secret, tiny);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("an uploads:write key can't do anything else", () => {
  const call = (method: string, path: string, body?: unknown) =>
    api.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${uploadKey}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it.each([
    ["GET", "/workspace"],
    ["GET", "/members"],
    ["GET", "/locales"],
    ["GET", "/categories"],
    ["GET", "/widget-settings"],
    ["GET", "/posts"],
    ["POST", "/posts", { translations: { en: { title: "Nope", contentMd: "x" } } }],
    ["POST", "/posts/abc/publish"],
    ["DELETE", "/posts/abc"],
    ["POST", "/assets", { url: "https://example.com/a.png" }],
    ["GET", "/subscribers"],
    ["GET", "/uploads"],
  ])("%s %s → 403", async (method, path, body?: unknown) => {
    const res = await call(method as string, path as string, body);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/only upload files/);
  });
});

/* ---------- helpers ---------- */

describe("content sniffing", () => {
  it("detects types from magic bytes", async () => {
    expect(sniffUploadType(gif)).toBe("image/gif");
    expect(sniffUploadType(tinyMp4())).toBe("video/mp4");
    expect(sniffUploadType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg");
    expect(sniffUploadType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(sniffUploadType(Buffer.from("<svg></svg>"))).toBeNull();
    expect(sniffUploadType(Buffer.from("<html></html>"))).toBeNull();
    expect(sniffUploadType(Buffer.alloc(0))).toBeNull();
  });

  it("does not take HEIC/AVIF or QuickTime for MP4", () => {
    const ftyp = (brands: string) => {
      const b = Buffer.from(`\0\0\0\0ftyp${brands}`, "latin1");
      b.writeUInt32BE(b.length, 0);
      return b;
    };
    expect(sniffUploadType(ftyp("heic\0\0\0\0mif1heic"))).toBeNull();
    expect(sniffUploadType(ftyp("avif\0\0\0\0avifmif1"))).toBeNull();
    expect(sniffUploadType(ftyp("qt  \0\0\0\0qt  "))).toBeNull();
    expect(sniffUploadType(ftyp("mp42\0\0\0\0mp42isom"))).toBe("video/mp4");
  });

  it("reads MP4 dimensions, or gives up cleanly", () => {
    expect(mp4Dimensions(tinyMp4(640, 360))).toEqual({ width: 640, height: 360 });
    expect(mp4Dimensions(tinyMp4().subarray(0, 40))).toBeNull();
  });
});

describe("byte ranges", () => {
  it.each([
    ["bytes=0-9", { start: 0, end: 9 }],
    ["bytes=90-", { start: 90, end: 99 }],
    ["bytes=-10", { start: 90, end: 99 }],
    ["bytes=50-500", { start: 50, end: 99 }],
    ["bytes=100-", "invalid"],
    ["bytes=-0", "invalid"],
    ["bytes=0-1,5-6", null],
  ])("%s", (header, expected) => {
    expect(parseRange(header, 100)).toEqual(expected);
  });
});
