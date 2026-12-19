import "./shim/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { requested, requestUrl } from "./shim/obsidian";
import { memThumbs, fakeShrink } from "./shim/thumbs";
import { MetaStore } from "../src/store";
import { drawCard } from "../src/card";
import { readingViewProcessor } from "../src/readingView";
import { DEFAULT_SETTINGS, LinkCardSettings } from "../src/settings";

function setup(s: Partial<LinkCardSettings>) {
  const settings = { ...DEFAULT_SETTINGS, ...s };
  let saved: any = null;
  // Fake network: records every address and answers like the shim's requestUrl. Checks run as in the real transport.
  const transport = async (url: string, check: any, o: any) => {
    const d = check(url);
    if (!d.allowed) throw new Error(d.reason);
    const r: any = await requestUrl({ url: d.fetchUrl });
    return { status: r.status, contentType: Object.values(r.headers)[0] as string, body: new Uint8Array(r.arrayBuffer).subarray(0, o.maxBytes), url: d.fetchUrl };
  };
  const store: MetaStore = new MetaStore(() => settings, async () => null, async (d) => { saved = d; }, (el) => drawCard(store, el), transport, memThumbs().t, fakeShrink);
  return { store, settings, saved: () => saved };
}

function render(html: string, store: MetaStore) {
  const el = document.createElement("div");
  el.innerHTML = html; // test fixture only: simulates Obsidian's rendered Markdown
  readingViewProcessor(store, () => true)(el, {} as any);
  return el;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("network switched off: cards render, nothing is requested", async () => {
  requested.length = 0;
  const { store } = setup({ fetchPreviews: false });
  const el = render(`<p><a class="external-link" href="https://example.com/my-great-post">https://example.com/my-great-post</a></p>
    <p>text <a class="external-link" href="https://inline.com">inline</a></p>
    <p><a class="external-link" href="https://a.com">Label A</a><br><a class="external-link" href="https://b.com">https://b.com</a><br>plain line</p>
    <pre><code>https://code.com</code></pre>`, store);
  const cards = el.querySelectorAll(".plc-card");
  assert.equal(cards.length, 3);
  assert.equal(cards[0].querySelector(".plc-title")!.textContent, "my great post");
  assert.equal(cards[1].querySelector(".plc-title")!.textContent, "Label A");
  assert.equal(cards[2].querySelector(".plc-host")!.textContent, "b.com");
  assert.ok(el.textContent!.includes("plain line"));
  assert.ok(el.querySelector("p a[href='https://inline.com']"), "inline link left alone");
  assert.equal(cards[0].querySelector("button[data-icon=download]"), null, "no fetch button when offline");
  await sleep(20);
  assert.deepEqual(requested, []);
});

test("a card fetches its preview on its own; no image when thumbnails are off", async () => {
  requested.length = 0;
  const { store } = setup({ loadImages: false });
  const el = render(`<p><a class="external-link" href="https://example.com/?utm_source=n">x</a></p>`, store);
  await sleep(50);
  assert.deepEqual(requested, ["https://example.com/"]);
  const card = el.querySelector(".plc-card")!;
  assert.equal(card.getAttribute("data-state"), "ready");
  assert.equal(card.querySelector(".plc-desc")!.textContent, "D");
  assert.equal(card.querySelector("img"), null);
});

test("with thumbnails on, the image is fetched and shown from a local file", async () => {
  requested.length = 0;
  const { store } = setup({ loadImages: true });
  const el = render(`<p><a class="external-link" href="https://site.com/a">https://site.com/a</a></p>
    <p><a class="external-link" href="https://10.0.0.1/a">https://10.0.0.1/a</a></p>`, store);
  await sleep(50);
  assert.deepEqual(requested, ["https://site.com/a", "https://cdn.example.com/i.png"]);
  const img = el.querySelector("img")!;
  assert.match(img.getAttribute("src")!, /^app:\/\/local\/.*\/thumbnails\/[0-9a-f]{40}\.webp$/);
});

test("reading view ignores front matter and code", () => {
  const { store } = setup({ fetchPreviews: false });
  const el = render(`
    <pre class="frontmatter language-yaml"><code><a class="external-link" href="https://fm.com">https://fm.com</a></code></pre>
    <div class="metadata-container"><p><a class="external-link" href="https://prop.com">https://prop.com</a></p></div>
    <pre><code>https://fenced.com</code></pre>
    <p><code>https://inline.com</code></p>
    <p><code><a class="external-link" href="https://inline2.com">https://inline2.com</a></code></p>
    <p><a class="external-link" href="https://keep.com">https://keep.com</a></p>`, store);
  const urls = Array.from(el.querySelectorAll<HTMLElement>(".plc-card")).map((c) => c.dataset.url);
  assert.deepEqual(urls, ["https://keep.com"]);
});

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { livePreviewField } from "./shim/obsidian";
import { livePreviewExtension } from "../src/livePreview";

test("live preview ignores front matter and code", () => {
  const { store } = setup({ fetchPreviews: false });
  const doc = [
    "---", "link: https://fm.com", "https://fm2.com", "---",
    "https://keep.com",
    "```", "https://fenced.com", "```",
    "`https://inline.com`",
    "",
    "    https://indented.com",
    "",
    "[Keep 2](https://keep2.com)",
  ].join("\n");
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [livePreviewField, livePreviewExtension(store, () => true)] }),
    parent,
  });
  const urls = Array.from(parent.querySelectorAll<HTMLElement>(".plc-card")).map((c) => c.dataset.url);
  assert.deepEqual(urls, ["https://keep.com", "https://keep2.com"]);
  view.destroy();
});

test("a label that is just the address shows the page title instead", async () => {
  requested.length = 0;
  const { store } = setup({ loadImages: false });
  const el = render(`<p><a class="external-link" href="https://site.com/p">https://site.com/p/</a></p>`, store);
  await sleep(50);
  assert.equal(el.querySelector(".plc-title")!.textContent, "T");
});

test("reading view: the whole card opens the link, with no buttons", () => {
  const { store } = setup({ fetchPreviews: false });
  const el = render(`<p><a class="external-link" href="https://site.com/q">x</a></p>`, store);
  assert.equal(el.querySelectorAll(".plc-card button, .plc-card .plc-edit").length, 0);
  const opened: string[] = [];
  const w = (globalThis as any).window;
  const prev = w.open;
  w.open = (u: string) => { opened.push(u); return null; };
  (el.querySelector(".plc-title") as HTMLElement).click();
  w.open = prev;
  assert.deepEqual(opened, ["https://site.com/q"]);
});

test("cards show no status text: only title and site, reason in the tooltip", async () => {
  requested.length = 0;
  const { store } = setup({});
  const el = render(`<p><a class="external-link" href="https://192.168.1.1/x">https://192.168.1.1/x</a></p>
    <p><a class="external-link" href="https://site.com/reset-password">https://site.com/reset-password</a></p>`, store);
  await sleep(30);
  for (const c of Array.from(el.querySelectorAll<HTMLElement>(".plc-card"))) {
    assert.equal(c.querySelector(".plc-note"), null);
    assert.doesNotMatch(c.textContent!, /skipped|answered|loading|No preview/);
    assert.match(c.querySelector(".plc-site")!.getAttribute("title")!, /^No preview: /);
  }
});
