import "./shim/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { oembedUrlFor, metaFromOembed, isConsentWall } from "../src/oembed";
import { MetaStore } from "../src/store";
import { drawCard } from "../src/card";
import { readingViewProcessor } from "../src/readingView";
import { DEFAULT_SETTINGS } from "../src/settings";
import { memThumbs, fakeShrink } from "./shim/thumbs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]);
const enc = (x: string) => new TextEncoder().encode(x);

test("YouTube links map to YouTube's own oEmbed endpoint", () => {
  const o = (v: string) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(v)}`;
  const w = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  assert.equal(oembedUrlFor("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s"), o(w));
  assert.equal(oembedUrlFor("https://youtu.be/dQw4w9WgXcQ?si=xyz"), o(w));
  assert.equal(oembedUrlFor("https://m.youtube.com/watch?v=dQw4w9WgXcQ"), o(w));
  assert.equal(oembedUrlFor("https://www.youtube.com/shorts/dQw4w9WgXcQ"), o(w));
  assert.equal(oembedUrlFor("https://www.youtube.com/live/dQw4w9WgXcQ"), o(w));
  assert.equal(oembedUrlFor("https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"),
    o("https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"));
  assert.equal(oembedUrlFor("https://www.youtube.com/channel/UCe2daFmkTywVRJZZ7sVOdOw"), null, "channels use the page itself");
  assert.equal(oembedUrlFor("https://evil-youtube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(oembedUrlFor("https://www.youtube.com/watch?v=<script>"), null);
});

test("oEmbed answers are read as plain text, only known fields", () => {
  const m = metaFromOembed(JSON.stringify({ title: " A <b>video</b> ", author_name: "Creator", provider_name: "YouTube",
    thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg", html: "<iframe src=evil>" }));
  assert.deepEqual(m, { title: "A <b>video</b>", description: "by Creator", siteName: "YouTube", imageUrl: "https://i.ytimg.com/vi/x/hqdefault.jpg" });
  assert.equal(metaFromOembed(JSON.stringify({ title: "t", thumbnail_url: "http://x/a.jpg" })).imageUrl, undefined);
  assert.throws(() => metaFromOembed("<html>"));
  assert.throws(() => metaFromOembed("{}"));
});

test("cookie consent pages are recognised", () => {
  assert.equal(isConsentWall("https://consent.youtube.com/m?continue=x", "Before you continue to YouTube"), true);
  assert.equal(isConsentWall("https://www.youtube.com/channel/x", "Before you continue to YouTube"), true);
  assert.equal(isConsentWall("https://www.youtube.com/channel/x", "Fireship"), false);
});

function setupStore(respond: (url: string) => { status: number; contentType: string; body: Uint8Array; url?: string }) {
  const calls: string[] = [];
  const store: MetaStore = new MetaStore(() => DEFAULT_SETTINGS, async () => null, async () => {}, (el) => drawCard(store, el),
    async (url, check) => {
      const d = check(url);
      if (!d.allowed) throw new Error(d.reason);
      calls.push(d.fetchUrl);
      const r = respond(d.fetchUrl);
      return { ...r, url: r.url ?? d.fetchUrl };
    }, memThumbs().t, fakeShrink);
  return { store, calls };
}

function render(store: MetaStore, url: string) {
  const el = document.createElement("div");
  el.innerHTML = `<p><a class="external-link" href="${url}">${url}</a></p>`;
  readingViewProcessor(store, () => true)(el, {} as any);
  return el;
}

test("a YouTube video card gets its real title, channel and thumbnail", async () => {
  const { store, calls } = setupStore((u) =>
    u.includes("/oembed")
      ? { status: 200, contentType: "application/json", body: enc(JSON.stringify({ title: "Never Gonna Give You Up", author_name: "Rick Astley", provider_name: "YouTube", thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" })) }
      : { status: 200, contentType: "image/jpeg", body: PNG });
  const el = render(store, "https://youtu.be/dQw4w9WgXcQ?si=tracking");
  await sleep(50);
  assert.equal(calls[0], "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
  assert.equal(calls[1], "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  assert.equal(el.querySelector(".plc-title")!.textContent, "Never Gonna Give You Up");
  assert.equal(el.querySelector(".plc-desc")!.textContent, "by Rick Astley");
  assert.ok(el.querySelector(".plc-thumb img"));
});

test("a YouTube channel card reads the channel page; is fetched, not skipped", async () => {
  const { store, calls } = setupStore((u) =>
    u.includes("/channel/")
      ? { status: 200, contentType: "text/html", body: enc(`<meta property="og:title" content="Some Channel"><meta property="og:image" content="https://yt3.googleusercontent.com/a.jpg">`) }
      : { status: 200, contentType: "image/jpeg", body: PNG });
  const el = render(store, "https://www.youtube.com/channel/UCe2daFmkTywVRJZZ7sVOdOw");
  await sleep(50);
  assert.equal(calls.length, 2);
  assert.equal(el.querySelector(".plc-title")!.textContent, "Some Channel");
  assert.ok(!el.textContent!.includes("preview skipped"));
});

test("a consent wall is not shown as the title; the fallback names what the link is", async () => {
  const { store } = setupStore(() => ({ status: 200, contentType: "text/html", url: "https://consent.youtube.com/m",
    body: enc("<title>Before you continue to YouTube</title>") }));
  const el = render(store, "https://www.youtube.com/channel/UCe2daFmkTywVRJZZ7sVOdOw");
  await sleep(50);
  assert.equal(el.querySelector(".plc-title")!.textContent, "channel · youtube.com");
});

test("every playlist link form is recognised", () => {
  const o = (v: string) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(v)}`;
  const pl = (id: string) => o(`https://www.youtube.com/playlist?list=${id}`);
  const ID = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG";
  assert.equal(oembedUrlFor(`https://www.youtube.com/playlist?list=${ID}`), pl(ID));
  assert.equal(oembedUrlFor(`https://youtube.com/playlist?list=${ID}&si=abc`), pl(ID));
  assert.equal(oembedUrlFor(`https://m.youtube.com/playlist?list=${ID}`), pl(ID));
  assert.equal(oembedUrlFor(`https://music.youtube.com/playlist?list=${ID}`), pl(ID));
  const album = "OLAK5uy_kV1rRj3cJ7qS0vQkRz0Gm0bUvDwXy1234"; // YouTube Music album
  assert.equal(oembedUrlFor(`https://music.youtube.com/playlist?list=${album}`), pl(album));
  // A link to one video inside a playlist shows that video (that is what it opens).
  const vid = o("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(oembedUrlFor(`https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=${ID}&index=3`), vid);
  assert.equal(oembedUrlFor(`https://youtu.be/dQw4w9WgXcQ?list=${ID}`), vid);
  assert.equal(oembedUrlFor(`https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=${ID}`), vid);
});

test("a playlist card gets its title, owner and thumbnail", async () => {
  const { store, calls } = setupStore((u) =>
    u.includes("/oembed")
      ? { status: 200, contentType: "application/json", body: enc(JSON.stringify({ title: "Lo-fi to study to", author_name: "Some Curator", provider_name: "YouTube", thumbnail_url: "https://i.ytimg.com/vi/abc/hqdefault.jpg" })) }
      : { status: 200, contentType: "image/jpeg", body: PNG });
  const el = render(store, "https://music.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG");
  await sleep(50);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /oembed\?format=json&url=https%3A%2F%2Fwww\.youtube\.com%2Fplaylist%3Flist%3DPLx0/);
  assert.equal(el.querySelector(".plc-title")!.textContent, "Lo-fi to study to");
  assert.equal(el.querySelector(".plc-desc")!.textContent, "by Some Curator");
  assert.ok(el.querySelector(".plc-thumb img"));
});
