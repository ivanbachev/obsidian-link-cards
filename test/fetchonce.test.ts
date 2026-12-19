import "./shim/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { livePreviewField } from "./shim/obsidian";
import { livePreviewExtension } from "../src/livePreview";
import { readingViewProcessor } from "../src/readingView";
import { MetaStore, CacheEntry } from "../src/store";
import { drawCard } from "../src/card";
import { DEFAULT_SETTINGS } from "../src/settings";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
(globalThis as any).window.open = () => null;

function setup(initial: Record<string, CacheEntry> | null = null, fail = false) {
  const calls: string[] = [];
  const settings = { ...DEFAULT_SETTINGS };
  let disk: Record<string, CacheEntry> | null = initial;
  const transport = async (url: string, check: any) => {
    const d = check(url);
    if (!d.allowed) throw new Error(d.reason);
    calls.push(d.fetchUrl);
    if (fail) return { status: 500, contentType: "text/html", body: new Uint8Array(), url };
    return { status: 200, contentType: "text/html", body: new TextEncoder().encode(`<title>Title of ${url}</title>`), url };
  };
  const make = () => {
    const store: MetaStore = new MetaStore(() => settings, async () => (disk ? JSON.parse(JSON.stringify(disk)) : null), async (d) => { disk = d; }, (el) => drawCard(store, el), transport);
    return store;
  };
  return { calls, make, settings };
}

function openReading(store: MetaStore, urls: string[]) {
  const el = document.createElement("div");
  el.innerHTML = urls.map((u) => `<p><a class="external-link" href="${u}">${u}</a></p>`).join("");
  readingViewProcessor(store, () => true)(el, {} as any);
  return el;
}

function openEditor(store: MetaStore, doc: string) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({ state: EditorState.create({ doc, extensions: [livePreviewField, livePreviewExtension(store, () => true)] }), parent });
  return { view, parent };
}

test("old links get their preview on their own, once, and never again, even after restart", async () => {
  const env = setup();
  const store = env.make();
  await store.init();
  openReading(store, ["https://a.com/", "https://a.com/", "https://b.com/"]);
  await sleep(30);
  openReading(store, ["https://a.com/", "https://b.com/"]); // open the note again
  const ed = openEditor(store, "https://a.com/\n");
  await sleep(30);
  assert.deepEqual(env.calls.sort(), ["https://a.com/", "https://b.com/"]);
  ed.view.destroy();
  await store.flush();

  // Restart Obsidian: a new store loads the saved file.
  const store2 = env.make();
  await store2.init();
  const el = openReading(store2, ["https://a.com/", "https://b.com/"]);
  await sleep(30);
  assert.equal(env.calls.length, 2, "nothing fetched after restart");
  assert.equal(el.querySelector(".plc-title")!.textContent, "Title of https://a.com/");
});

test("a newly pasted link is fetched once its card appears, and only once", async () => {
  const env = setup();
  const store = env.make();
  await store.init();
  const ed = openEditor(store, "Some text\n");
  ed.view.dispatch({ changes: { from: ed.view.state.doc.length, insert: "https://pasted.com/a\nnot a link https://inline.com\n" }, userEvent: "input.paste" });
  await sleep(30);
  assert.deepEqual(env.calls, ["https://pasted.com/a"]);
  ed.view.dispatch({ changes: { from: 0, insert: "https://pasted.com/a\n" }, userEvent: "input.paste" });
  await sleep(30);
  assert.equal(env.calls.length, 1);
  ed.view.destroy();
});

test("a link being typed is not fetched until the line is finished", async () => {
  const env = setup();
  const store = env.make();
  await store.init();
  const ed = openEditor(store, "\n");
  ed.view.focus = () => {};
  Object.defineProperty(ed.view, "hasFocus", { get: () => true });
  const url = "https://typed.example.com/page";
  for (const ch of url) {
    const pos = ed.view.state.selection.main.head;
    ed.view.dispatch({ changes: { from: pos, insert: ch }, selection: { anchor: pos + 1 }, userEvent: "input.type" });
  }
  await sleep(20);
  assert.deepEqual(env.calls, [], "nothing while the cursor is still on the line");
  ed.view.dispatch({ selection: { anchor: ed.view.state.doc.length } });
  await sleep(30);
  assert.deepEqual(env.calls, [url]);
  ed.view.destroy();
});

test("old saved previews are not refreshed automatically", async () => {
  const env = setup({ "https://old.com/": { fetchedAt: 0, meta: { title: "From 1970" } } });
  const store = env.make();
  await store.init();
  openReading(store, ["https://old.com/"]);
  await sleep(30);
  assert.deepEqual(env.calls, []);
});

test("a failed fetch is not retried while Obsidian runs, and once after a restart", async () => {
  const env = setup(null, true);
  const store = env.make();
  await store.init();
  const first = openReading(store, ["https://down.com/"]);
  await sleep(30);
  assert.doesNotMatch(first.textContent!, /answered/, "no error text on the card");
  assert.match(first.querySelector(".plc-site")!.getAttribute("title")!, /answered 500/);
  await sleep(30);
  openReading(store, ["https://down.com/"]);
  await sleep(30);
  assert.deepEqual(env.calls, ["https://down.com/"]);
  await store.flush();
  const store2 = env.make(); // restart: the failure was not saved
  await store2.init();
  openReading(store2, ["https://down.com/"]);
  await sleep(30);
  assert.equal(env.calls.length, 2);
});

test("cards have no buttons at all in reading view (no refresh, retry or open icon)", async () => {
  const ok = setup({ "https://a.com/": { fetchedAt: 1, meta: { title: "Saved" } } });
  const s1 = ok.make();
  await s1.init();
  const failing = setup(null, true);
  const s2 = failing.make();
  await s2.init();
  const a = openReading(s1, ["https://a.com/"]);
  const b = openReading(s2, ["https://down.com/"]);
  await sleep(30);
  for (const el of [a, b]) {
    assert.equal(el.querySelectorAll(".plc-card button, .plc-card .plc-edit").length, 0);
  }
  assert.deepEqual(ok.calls, []);
});

test("every privacy rule still applies to automatic fetching", async () => {
  const env = setup();
  const store = env.make();
  await store.init();
  openReading(store, ["https://192.168.1.1/", "https://x.com/reset?token=1", "http://plain.com/"]);
  await sleep(30);
  assert.deepEqual(env.calls, []);
});

test("switching previews off stops all fetching but keeps saved previews visible", async () => {
  const env = setup({ "https://saved.com/": { fetchedAt: 1, meta: { title: "Saved" } } });
  env.settings.fetchPreviews = false;
  const store = env.make();
  await store.init();
  const el = openReading(store, ["https://saved.com/", "https://new.com/"]);
  await sleep(30);
  assert.deepEqual(env.calls, []);
  assert.equal(el.querySelector(".plc-title")!.textContent, "Saved");
  assert.equal(el.querySelector("button[data-icon=refresh-cw]"), null, "no refresh button while off");
});

test("live preview: a callout-style </> button, and the arrow keys, reveal the raw link", async () => {
  const env = setup({ "https://a.com/": { fetchedAt: 1, meta: { title: "Saved" } } });
  const store = env.make();
  await store.init();
  const ed = openEditor(store, "Intro\nhttps://a.com/\nEnd");
  Object.defineProperty(ed.view, "hasFocus", { get: () => true });
  ed.view.focus = () => {};
  ed.view.dispatch({ selection: { anchor: 0 } });
  assert.equal(ed.parent.querySelectorAll(".plc-card button").length, 0, "no other buttons");
  const edit = ed.parent.querySelector<HTMLElement>(".plc-card .edit-block-button")!;
  assert.equal(edit.dataset.icon, "code-2");
  edit.click();
  assert.equal(ed.view.state.doc.lineAt(ed.view.state.selection.main.head).number, 2);
  assert.equal(ed.parent.querySelector(".plc-card"), null, "card steps aside");
  assert.ok(ed.parent.textContent!.includes("https://a.com/"));
  ed.view.dispatch({ selection: { anchor: 0 } }); // move away: card returns
  assert.ok(ed.parent.querySelector(".plc-card"));
  ed.view.dispatch({ selection: { anchor: ed.view.state.doc.line(2).from } }); // arrow down onto it
  assert.equal(ed.parent.querySelector(".plc-card"), null);
  ed.view.destroy();
});
