import { assetSizes, type Ctx } from "@featherlog/core";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/uploads/[...key]/route";
import { storage } from "@/lib/storage";
import { EMAIL_IMAGE_MAX_BYTES, emailCopy, emailSafe, needsEmailCopy } from "@/server/media";
import { emailImageUrl } from "@/server/newsletters/email";
import { heavyGifs } from "@/server/newsletters/images";

vi.mock("@featherlog/core", async (orig) => ({
  ...(await orig<typeof import("@featherlog/core")>()),
  assetSizes: vi.fn(),
}));

const id = Math.random().toString(36).slice(2);
const keys = ["logo.webp", "logo.webp.png", "shot.webp", "shot.webp.jpg"].map(
  (k) => `test/${id}/${k}`,
);
afterAll(() => Promise.all(keys.map((k) => storage.delete(k))));

describe("email-safe image copies", () => {
  it("turns transparent WebP into PNG and opaque WebP into JPEG, once", async () => {
    const make = (alpha: number) =>
      sharp({
        create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 255, alpha } },
      })
        .webp()
        .toBuffer();
    await storage.put(`test/${id}/logo.webp`, await make(0.5), "image/webp");
    await storage.put(`test/${id}/shot.webp`, await make(1), "image/webp");

    const logo = await emailCopy(`test/${id}/logo.webp`);
    expect(logo?.key).toBe(`test/${id}/logo.webp.png`);
    expect((await sharp(logo!.body).metadata()).format).toBe("png");
    const shot = await emailCopy(`test/${id}/shot.webp`);
    expect(shot?.key).toBe(`test/${id}/shot.webp.jpg`);
    expect((await sharp(shot!.body).metadata()).format).toBe("jpeg");
    // Second request reuses the stored copy.
    expect((await emailCopy(`test/${id}/shot.webp`))?.key).toBe(shot!.key);

    expect(await emailCopy(`test/${id}/missing.webp`)).toBeNull();
    expect(needsEmailCopy("a/b.webp")).toBe(true);
    expect(needsEmailCopy("a/b.gif")).toBe(false);
  });
});

describe("email copies stay small", () => {
  /** A noisy picture (compresses badly) of the given size. */
  const noisy = (width: number, height: number, channels: 3 | 4) => {
    const raw = Buffer.alloc(width * height * channels);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    if (channels === 4) for (let i = 3; i < raw.length; i += 4) raw[i] = 200;
    return sharp(raw, { raw: { width, height, channels } }).webp({ quality: 95 }).toBuffer();
  };

  it("turns a big opaque WebP into a JPEG of at most 1200 px and under 1 MB", async () => {
    const out = await emailSafe(await noisy(3000, 2000, 3));
    const meta = await sharp(out.body).metadata();
    expect(out.ext).toBe("jpg");
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBeLessThanOrEqual(1200);
    expect(out.body.byteLength).toBeLessThan(EMAIL_IMAGE_MAX_BYTES);
  });

  it("keeps a transparent WebP as PNG when it fits, and stays under 1 MB when it doesn't", async () => {
    const small = await emailSafe(
      await sharp({
        create: {
          width: 800,
          height: 400,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .webp()
        .toBuffer(),
    );
    expect(small.ext).toBe("png");
    const big = await emailSafe(await noisy(2400, 1600, 4));
    expect((await sharp(big.body).metadata()).width).toBeLessThanOrEqual(1200);
    expect(big.body.byteLength).toBeLessThan(EMAIL_IMAGE_MAX_BYTES);
  });
});

describe("the uploads route with ?format=email", () => {
  const key = `test/${id}/broken.webp`;
  afterAll(() => storage.delete(key));

  it("serves the original when the copy can't be made", async () => {
    await storage.put(key, Buffer.from("not really a webp"), "image/webp");
    const res = await GET(new Request(`http://app.test/uploads/${key}?format=email`), {
      params: Promise.resolve({ key: key.split("/") }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(await res.text()).toBe("not really a webp");
  });
});

describe("heavy GIF warnings", () => {
  it("lists our own GIFs over 3 MB, and leaves GIFs as GIFs", async () => {
    vi.mocked(assetSizes).mockResolvedValueOnce(
      new Map([
        ["images/ws/big.gif", 4 * 1024 * 1024],
        ["images/ws/small.gif", 1024],
      ]),
    );
    const md = `![Big](${storage.url("images/ws/big.gif")}) ![](${storage.url("images/ws/small.gif")}) ![](https://cdn.other.com/huge.gif) ![](${storage.url("images/ws/a.webp")})`;
    const heavy = await heavyGifs({} as Ctx, [md]);
    expect(heavy).toEqual([{ url: storage.url("images/ws/big.gif"), bytes: 4 * 1024 * 1024 }]);
    expect(vi.mocked(assetSizes).mock.lastCall?.[1].sort()).toEqual([
      "images/ws/big.gif",
      "images/ws/small.gif",
    ]);
    expect(emailImageUrl(storage.url("images/ws/big.gif"))).toBe(storage.url("images/ws/big.gif"));
  });
});
