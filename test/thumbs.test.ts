import "./shim/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import { imageSize, canvasShrinker, THUMB_NAME } from "../src/thumbs";
import { MetaStore, CacheEntry } from "../src/store";
import { drawCard } from "../src/card";
import { readingViewProcessor } from "../src/readingView";
import { DEFAULT_SETTINGS } from "../src/settings";
import { memThumbs, fakeShrink } from "./shim/thumbs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PNG = (w: number, h: number) => {
  const b = new Uint8Array(32);
  b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
};
const enc = (x: string) => new TextEncoder().encode(x);
const page = `<title>Page</title><meta property="og:image" content="https://cdn.example.com/og.png">`;

function setup(initial: Record<string, unknown> | null, image: Uint8Array = PNG(1200, 630)) {
  const th = memThumbs();
  const calls: string[] = [];
  let disk: any = initial;
  const store: MetaStore = new MetaStore(() => DEFAULT_SETTINGS, async () => (disk ? JSON.parse(JSON.stringify(disk)) : null), async (d) => { disk = d; },
    (el) => drawCard(store, el),
    async (url, check) => {
      const d = check(url);
      if (!d.allowed) throw new Error(d.reason);
      calls.push(d.fetchUrl);
      return url.includes("cdn.") ? { status: 200, contentType: "image/png", body: image, url } : { status: 200, contentType: "text/html", body: enc(page), url };
    }, th.t, fakeShrink);
  return { store, th, calls, disk: () => disk };
}

function render(store: MetaStore, url: string) {
  const el = document.createElement("div");
  el.innerHTML = `<p><a class="external-link" href="${url}">${url}</a></p>`;
  readingViewProcessor(store, () => true)(el, {} as any);
  return el;
}

test("image sizes are read from the header without decoding", () => {
  assert.deepEqual(imageSize(PNG(1200, 630), "image/png"), { w: 1200, h: 630 });
  assert.deepEqual(imageSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00]), "image/gif"), { w: 320, h: 240 });
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x76, 0x04, 0xb0, 3, 0, 0]);
  assert.deepEqual(imageSize(jpg, "image/jpeg"), { w: 1200, h: 630 });
  const webp = new Uint8Array(30);
  webp.set(enc("RIFF"), 0); webp.set(enc("WEBPVP8X"), 8);
  webp.set([0xaf, 0x04, 0x00, 0x75, 0x02, 0x00], 24);
  assert.deepEqual(imageSize(webp, "image/webp"), { w: 1200, h: 630 });
});

test("a tiny file claiming huge dimensions is never decoded", async () => {
  let decoded = 0;
  (globalThis as any).createImageBitmap = async () => { decoded++; throw new Error("x"); };
  assert.equal(await canvasShrinker(PNG(100000, 100000), "image/png"), null);
  assert.equal(decoded, 0);
});

test("a thumbnail is saved as a small file named by the link's hash; cache.json keeps text only", async () => {
  const env = setup(null);
  await env.store.init();
  const url = "https://site.example.com/article";
  const el = render(env.store, url);
  await sleep(50);
  await env.store.flush();
  const expected = createHash("sha256").update(url).digest("hex").slice(0, 40) + ".webp";
  assert.deepEqual([...env.th.files.keys()], [expected]);
  assert.equal(env.th.files.get(expected)!.length, 30, "the shrunk bytes, not the original");
  const saved = env.disk()[url];
  assert.deepEqual(saved.meta.image, expected);
  assert.equal(saved.meta.imageBytes, 30);
  assert.equal(saved.meta.imageData, undefined);
  assert.ok(!JSON.stringify(env.disk()).includes("base64"), "no image data in cache.json");
  assert.ok(!JSON.stringify(env.disk()).includes("cdn.example.com"), "image address not kept");
  const src = el.querySelector("img")!.getAttribute("src")!;
  assert.ok(src.startsWith("app://local/") && src.endsWith("/thumbnails/" + expected), "shown from the local file only");
  assert.ok(THUMB_NAME.test(expected));
});

test("SVG or HTML posing as an image is never saved", async () => {
  for (const bad of [enc("<svg onload=alert(1)>"), enc("<html><script>")]) {
    const env = setup(null, bad);
    await env.store.init();
    const el = render(env.store, "https://x.example.com/p");
    await sleep(50);
    assert.equal(env.th.files.size, 0);
    assert.equal(el.querySelector("img"), null);
  }
});

test("old thumbnails inside cache.json are moved into files once", async () => {
  const png = Buffer.from(PNG(800, 400)).toString("base64");
  const env = setup({ "https://old.example.com/": { fetchedAt: 1, meta: { title: "Old", imageData: `data:image/png;base64,${png}` } } });
  await env.store.init();
  await sleep(30);
  await env.store.flush();
  assert.equal(env.th.files.size, 1);
  const e = env.disk()["https://old.example.com/"];
  assert.equal(e.meta.imageData, undefined);
  assert.ok(THUMB_NAME.test(e.meta.image));
  assert.deepEqual(env.calls, [], "moving them needs no network");
});

test("the size cap deletes the oldest thumbnails; their text previews stay", async () => {
  const name = (c: string) => c.repeat(40) + ".webp";
  const env = setup({
    "https://a.example.com/": { fetchedAt: 1, meta: { title: "A", image: name("a"), imageBytes: 30 * 1024 * 1024 } },
    "https://b.example.com/": { fetchedAt: 2, meta: { title: "B", image: name("b"), imageBytes: 30 * 1024 * 1024 } },
  });
  await env.store.init();
  render(env.store, "https://c.example.com/new"); // a new preview triggers the check
  await sleep(50);
  await env.store.flush();
  assert.ok(env.th.log.includes("remove " + name("a")));
  assert.ok(!env.th.log.includes("remove " + name("b")));
  assert.equal(env.disk()["https://a.example.com/"].meta.title, "A");
  assert.equal(env.disk()["https://a.example.com/"].meta.image, undefined);
});

test("clearing saved previews deletes the thumbnails folder", async () => {
  const env = setup(null);
  await env.store.init();
  render(env.store, "https://site.example.com/z");
  await sleep(50);
  await env.store.clear();
  assert.equal(env.th.files.size, 0);
  assert.ok(env.th.log.includes("clear"));
});

test("a tampered cache can't point a thumbnail at another file", async () => {
  const env = setup({ "https://t.example.com/": { fetchedAt: 1, meta: { title: "T", image: "../../../Notes/Private.md" } } });
  await env.store.init();
  const el = render(env.store, "https://t.example.com/");
  await sleep(20);
  assert.equal(el.querySelector("img"), null);
});
