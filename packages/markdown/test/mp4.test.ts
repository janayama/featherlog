import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src";

const render = async (md: string) => (await renderMarkdown(md, { highlight: false })).html;

describe("uploaded MP4 clips", () => {
  it("renders ![alt](…/clip.mp4) as a muted looping video", async () => {
    const out = await render("![New filters](https://cdn.example.com/videos/w/abc.mp4)");
    expect(out).toBe(
      '<p><video src="https://cdn.example.com/videos/w/abc.mp4" autoplay muted loop playsinline preload="metadata" aria-label="New filters"></video></p>',
    );
  });

  it("keeps size hints and ignores the query string", async () => {
    const out = await render("![](https://x.test/a.MP4?v=2 =640x*)");
    expect(out).toContain('<video src="https://x.test/a.MP4?v=2"');
    expect(out).toContain('width="640"');
    expect(out).not.toContain("aria-label");
  });

  it("leaves other images alone", async () => {
    expect(await render("![x](https://x.test/a.gif)")).toContain('<img src="https://x.test/a.gif"');
    expect(await render("![x](https://x.test/mp4.png)")).toContain("<img");
  });

  it("resolves relative URLs against baseUrl", async () => {
    const { html } = await renderMarkdown("![](/uploads/videos/w/a.mp4)", {
      highlight: false,
      baseUrl: "https://app.test",
    });
    expect(html).toContain('<video src="https://app.test/uploads/videos/w/a.mp4"');
  });

  it("opens no injection path", async () => {
    // Unsafe protocols are dropped by the sanitizer before the swap.
    expect(await render("![x](javascript:alert(1)//a.mp4)")).not.toMatch(/<video|javascript:/);
    // Quotes in alt/title stay escaped attribute text.
    const out = await render('![a" onerror="alert(1)](https://x.test/a.mp4 "t\\" onload=\\"x")');
    const bare = out.replace(/"[^"]*"/g, '""');
    expect(bare).not.toMatch(/\son\w+=/);
    expect(out).toContain('aria-label="a&#x22; onerror=&#x22;alert(1)"');
    // Raw <video> HTML in Markdown is still stripped.
    expect(
      await render('<video src="https://x.test/a.mp4" onplay="alert(1)"></video>'),
    ).not.toContain("<video");
  });
});
