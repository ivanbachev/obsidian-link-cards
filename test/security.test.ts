import "./shim/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
const http = require("http") as typeof import("http");
const zlib = require("zlib") as typeof import("zlib");
const https = require("https") as typeof import("https");
import { readFileSync, readdirSync } from "fs";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isPrivateHost, looksSensitive } from "../src/urls";
import { decideFetch, decideImageFetch } from "../src/policy";
import { DEFAULT_SETTINGS } from "../src/settings";
import { MetaStore, sanitizeCache } from "../src/store";
import { drawCard } from "../src/card";
import { isSafeImageData } from "../src/metadata";
import { makeSafeLookup, nodeGet } from "../src/net";
import { readingViewProcessor } from "../src/readingView";
import { livePreviewExtension } from "../src/livePreview";
import { livePreviewField, requested } from "./shim/obsidian";

const AUTO = { ...DEFAULT_SETTINGS, loadImages: true };

// ---------- Address rules ----------

test("every encoding of a private address is refused", () => {
  const bad = [
    "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://017700000001/", "https://127.1/",
    "https://0/", "https://[::1]/", "https://[0:0:0:0:0:0:0:1]/", "https://[::]/",
    "https://[::ffff:127.0.0.1]/", "https://[::ffff:7f00:1]/", "https://[::ffff:a9fe:a9fe]/",
    "https://[::127.0.0.1]/", "https://[64:ff9b::7f00:1]/", "https://[2002:c0a8:101::]/", "https://[2001:0:4136::]/",
    "https://[fd12:3456::1]/", "https://[fe80::1]/", "https://[ff02::1]/",
    "https://169.254.169.254/latest/meta-data/", "https://metadata.google.internal/", "https://100.100.100.200/",
    "https://192.168.1.1/", "https://10.0.0.1/", "https://172.31.255.255/", "https://198.18.0.1/",
    "https://localhost/", "https://localhost./", "https://ＬＯＣＡＬＨＯＳＴ/", "https://app.localhost/",
    "https://router/", "https://nas.local/", "https://printer.lan/", "https://x.home.arpa/", "https://abc.onion/",
    "https://255.255.255.255/",
  ];
  for (const u of bad) assert.equal(decideFetch(u, AUTO).allowed, false, u);
  const good = ["https://example.org/", "https://1.1.1.1/", "https://[2606:4700:4700::1111]/", "https://☃.com/", "https://172.32.0.1/"];
  for (const u of good) assert.equal(decideFetch(u, AUTO).allowed, true, u);
});

test("DNS answers are classified the same way", () => {
  for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "fe80::abcd", "10.1.1.1", "not-an-ip:zz"]) {
    assert.equal(isPrivateHost(a), true, a);
  }
  for (const a of ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"]) assert.equal(isPrivateHost(a), false, a);
});

test("other refused targets", () => {
  for (const u of ["file:///etc/passwd", "ftp://example.com/", "data:text/html,hi", "javascript:alert(1)",
    "https://user:pw@example.com/", "https://example.com:22/", "http://example.com/"]) {
    assert.equal(decideFetch(u, AUTO).allowed, false, u);
  }
  assert.equal(decideImageFetch("http://example.com/a.png", { ...AUTO, allowHttp: true }).allowed, false, "images https only");
  assert.equal(decideImageFetch("https://example.com/a.png", { ...AUTO, loadImages: false }).allowed, false);
});

test("links that look private or one-time are never fetched", () => {
  for (const u of [
    "https://example.com/reset-password?token=abc", "https://example.com/api?api_key=1",
    "https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Signature=deadbeef", "https://news.example.com/unsubscribe/123",
    "https://app.example.com/auth/callback?code=xyz", "https://example.com/invite/abc",
    "https://example.com/account/reset-password", "https://example.com/email/confirm?id=5",
    "https://accounts.example.com/login?code=abc&state=xyz",
  ]) {
    assert.equal(looksSensitive(u), true, u);
    assert.equal(decideFetch(u, AUTO).allowed, false, u);
  }
  for (const u of ["https://en.wikipedia.org/wiki/Obsidian", "https://github.com/obsidianmd/obsidian-api", "https://example.com/blog/2024/my-post",
    "https://uxdesign.cc/how-can-ai-ui-capture-intent-d7a6d0393ded", "https://medium.com/@someone/a-long-article-title-here-3f9a1b2c4d5e",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.reddit.com/r/ObsidianMD/comments/1abc2de/some_title/",
    "https://www.amazon.com/dp/B08N5WRWNW", "https://stackoverflow.com/questions/12345678/how-to-do-x",
    "https://x.com/someone/status/1790000000000000000", "https://learn.microsoft.com/en-us/microsoftteams/",
    "https://www.nytimes.com/2024/05/01/technology/ai-article.html", "https://someone.substack.com/p/my-post-title"]) {
    assert.equal(looksSensitive(u), false, u);
  }
  assert.equal(decideFetch("https://example.com/?token=1", { ...AUTO, skipSensitive: false }).allowed, true);
});

// ---------- Desktop network path ----------

test("DNS lookup refuses names that resolve to private addresses (rebinding)", async () => {
  const lookup = makeSafeLookup((host, cb) => cb(null, host === "evil.example" ? [{ address: "93.184.215.14", family: 4 }, { address: "127.0.0.1", family: 4 }] : [{ address: "93.184.215.14", family: 4 }]));
  const run = (h: string) => new Promise<string>((res) => lookup(h, { all: true }, (e: any) => res(e ? e.message : "ok")));
  assert.match(await run("evil.example"), /private/);
  assert.equal(await run("good.example"), "ok");
});

function server(): Promise<{ base: string; close: () => void }> {
  const bomb = zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024));
  const srv = http.createServer((req, res) => {
    if (req.url === "/to-private") { res.writeHead(302, { location: "/private" }); return res.end(); }
    if (req.url === "/to-file") { res.writeHead(301, { location: "file:///etc/passwd" }); return res.end(); }
    if (req.url === "/loop") { res.writeHead(302, { location: "/loop" }); return res.end(); }
    if (req.url === "/hop") { res.writeHead(302, { location: "/page" }); return res.end(); }
    if (req.url === "/bomb") { res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }); return res.end(bomb); }
    if (req.url === "/headers") { res.writeHead(200, { "content-type": "text/plain" }); return res.end(JSON.stringify(req.headers)); }
    res.writeHead(200, { "content-type": "text/html", "set-cookie": "track=1" });
    res.end(`<title>${req.url}</title>`);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => {
    const { port } = srv.address() as any;
    r({ base: `http://127.0.0.1:${port}`, close: () => srv.close() });
  }));
}

// The test server is on 127.0.0.1, so this checker stands in for the real policy: it allows the
// test server but refuses "/private" and anything not http.
const testCheck = (u: string) => {
  const x = new URL(u);
  if (x.protocol !== "http:" || x.pathname === "/private") return { allowed: false as const, reason: "blocked" };
  return { allowed: true as const, fetchUrl: u };
};
const deps = { http, https, zlib, lookup: makeSafeLookup((_h, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }])) };
const opts = { accept: "text/html", maxBytes: 1024 * 1024, timeoutMs: 3000 };

test("every redirect is checked again", async () => {
  const s = await server();
  try {
    await assert.rejects(nodeGet(deps, s.base + "/to-private", testCheck, opts), /Redirect refused/);
    await assert.rejects(nodeGet(deps, s.base + "/to-file", testCheck, opts), /Redirect refused/);
    await assert.rejects(nodeGet(deps, s.base + "/loop", testCheck, opts), /Too many redirects/);
    const ok = await nodeGet(deps, s.base + "/hop", testCheck, opts);
    assert.equal(ok.url, s.base + "/page");
    assert.match(Buffer.from(ok.body).toString(), /\/page/);
  } finally { s.close(); }
});

test("compressed responses cannot exhaust memory", async () => {
  const s = await server();
  try {
    const r = await nodeGet(deps, s.base + "/bomb", testCheck, opts);
    assert.equal(r.body.length, opts.maxBytes);
  } finally { s.close(); }
});

test("requests carry no cookies, referer or credentials", async () => {
  const s = await server();
  try {
    await nodeGet(deps, s.base + "/page", testCheck, opts); // server sets a cookie here
    const r = await nodeGet(deps, s.base + "/headers", testCheck, opts);
    const h = JSON.parse(Buffer.from(r.body).toString());
    assert.equal(h.cookie, undefined);
    assert.equal(h.referer, undefined);
    assert.equal(h.authorization, undefined);
    assert.deepEqual(Object.keys(h).sort(), ["accept", "accept-encoding", "accept-language", "connection", "host", "user-agent"]);
  } finally { s.close(); }
});

// ---------- No network by default ----------

test("with previews switched off, nothing touches the network", async () => {
  const calls: string[] = [];
  const g = globalThis as any;
  const saved = { fetch: g.fetch, XHR: g.XMLHttpRequest, WS: g.WebSocket, ES: g.EventSource, beacon: g.navigator?.sendBeacon, open: g.window.open };
  g.fetch = (u: any) => { calls.push("fetch " + u); return Promise.reject(new Error("no")); };
  g.XMLHttpRequest = class { open(_m: string, u: string) { calls.push("xhr " + u); } send() {} };
  g.WebSocket = class { constructor(u: string) { calls.push("ws " + u); } };
  g.EventSource = class { constructor(u: string) { calls.push("sse " + u); } };
  g.window.open = () => null;
  const origReq = http.request, origReqS = https.request;
  (http as any).request = (...a: any[]) => { calls.push("http"); return origReq.apply(http, a as any); };
  (https as any).request = (...a: any[]) => { calls.push("https"); return origReqS.apply(https, a as any); };
  requested.length = 0;
  try {
    const transport = async (u: string) => { calls.push("transport " + u); throw new Error("no"); };
    const OFF = { ...DEFAULT_SETTINGS, fetchPreviews: false };
    const store: MetaStore = new MetaStore(() => OFF, async () => null, async () => {}, (el) => drawCard(store, el), transport);
    const el = document.createElement("div");
    el.innerHTML = `<p><a class="external-link" href="https://example.com/a">https://example.com/a</a></p>`;
    readingViewProcessor(store, () => true)(el, {} as any);
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const view = new EditorView({ state: EditorState.create({ doc: "https://example.com/b\n[x](https://example.com/c)", extensions: [livePreviewField, livePreviewExtension(store, () => true)] }), parent });
    const cards = [...el.querySelectorAll<HTMLElement>(".plc-card"), ...parent.querySelectorAll<HTMLElement>(".plc-card")];
    assert.equal(cards.length, 3);
    for (const c of cards) {
      assert.equal(c.querySelector("img"), null);
      c.querySelectorAll<HTMLElement>("a, button").forEach((b) => b.click());
    }
    await new Promise((r) => setTimeout(r, 50));
    view.destroy();
    assert.deepEqual(calls, []);
    assert.deepEqual(requested, []);
  } finally {
    Object.assign(g, { fetch: saved.fetch, XMLHttpRequest: saved.XHR, WebSocket: saved.WS, EventSource: saved.ES });
    g.window.open = saved.open;
    (http as any).request = origReq; (https as any).request = origReqS;
  }
});

// ---------- Notes are never changed ----------

test("live preview never changes the note, even when editing a card", () => {
  const store: MetaStore = new MetaStore(() => DEFAULT_SETTINGS, async () => null, async () => {}, (el) => drawCard(store, el), async () => { throw new Error("no"); });
  const doc = "# Title\n\nhttps://example.com/a\n\n[Label](https://example.com/b)\n";
  let changes = 0;
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [livePreviewField, livePreviewExtension(store, () => true), EditorView.updateListener.of((u) => { if (u.docChanged) changes++; })] }),
    parent,
  });
  (globalThis as any).window.open = () => null;
  for (const b of parent.querySelectorAll<HTMLElement>(".plc-card a, .plc-card button")) b.click();
  assert.equal(changes, 0);
  assert.equal(view.state.doc.toString(), doc);
  view.destroy();
});

test("a tampered cache file cannot inject content", () => {
  const c = sanitizeCache({
    "javascript:alert(1)": { meta: { title: "x" }, fetchedAt: 1 },
    "https://ok.com/": {
      fetchedAt: "soon", evil: "<script>",
      meta: { title: "Hi\u202e there", imageData: "data:image/svg+xml;base64,PHN2Zz4=", image: "../../../notes/secret.md", imageUrl: "https://tracker.example/p.gif", extra: 1 },
    },
    "https://ok2.com/": { fetchedAt: 2, meta: { imageData: "data:image/png;base64,iVBORw0KGgo=" } },
  });
  assert.deepEqual(Object.keys(c), ["https://ok.com/", "https://ok2.com/"]);
  assert.deepEqual(c["https://ok.com/"], { fetchedAt: 0, meta: { title: "Hi there", description: undefined, siteName: undefined, image: undefined, imageData: undefined } });
  assert.ok(c["https://ok2.com/"].meta?.imageData);
  assert.equal(isSafeImageData("data:image/png;base64,AAA=\"><script>"), false);
  assert.equal(sanitizeCache("garbage" as any) && Object.keys(sanitizeCache(null)).length, 0);
});

// ---------- Static audit of the source and the built bundle ----------

const SRC = readdirSync("src").map((f) => ({ name: "src/" + f, text: readFileSync("src/" + f, "utf8") }));
const BUNDLE = { name: "main.js", text: readFileSync("main.js", "utf8") };

test("no unsafe or hidden network APIs anywhere", () => {
  const forbidden: [string, RegExp][] = [
    ["fetch()", /(^|[^.\w])fetch\s*\(/], ["XMLHttpRequest", /XMLHttpRequest/], ["WebSocket", /WebSocket/],
    ["EventSource", /EventSource/], ["sendBeacon", /sendBeacon/], ["eval", /\beval\s*\(/], ["new Function", /new Function\s*\(/],
    ["innerHTML", /innerHTML/], ["outerHTML", /outerHTML/], ["insertAdjacentHTML", /insertAdjacentHTML/],
    ["document.write", /document\.write/], ["child_process", /child_process/], ["electron", /require\(["']electron/],
    ["iframe", /["']iframe["']/], ["remote <img src>", /src:\s*["']https?:/], ["setTimeout(string)", /setTimeout\(\s*["'`]/],
  ];
  for (const f of [...SRC, BUNDLE]) for (const [n, re] of forbidden) assert.doesNotMatch(f.text, re, `${n} in ${f.name}`);
});

test("the only hard-coded web addresses are YouTube's own, for YouTube links", () => {
  const urls = [...new Set(BUNDLE.text.match(/https?:\/\/[^\s"'`)]+/g) ?? [])];
  assert.ok(urls.length > 0);
  for (const u of urls) assert.match(u, /^https:\/\/www\.youtube\.com\/(watch\?v=|playlist\?list=|oembed\?format=json&url=)\$\{/, u);
});

test("the bundle only loads Obsidian, CodeMirror and Node networking built-ins", () => {
  const mods = [...new Set([...BUNDLE.text.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(mods, ["@codemirror/language", "@codemirror/state", "@codemirror/view", "dns", "http", "https", "obsidian", "zlib"]);
});

test("the plugin writes only its cache and its thumbnails folder", () => {
  for (const f of [...SRC, BUNDLE]) {
    // Any use of the vault, the file manager or the editor must be one of these calls.
    const uses = [...f.text.matchAll(/\b(vault|fileManager|editor|metadataCache)\b((?:\.\w+)+)/g)].map((m) => m[1] + m[2]);
    const allowed = ["vault.adapter.read", "vault.adapter.exists", "vault.adapter.write", "vault.adapter.writeBinary",
      "vault.adapter.mkdir", "vault.adapter.remove", "vault.adapter.rmdir", "vault.adapter.getResourcePath", "editor.cm",
      "vault.getMarkdownFiles", "vault.getFiles", "vault.cachedRead", // these three only read, for the cleanup
      "vault.configDir"]; // the settings text names the config folder
    for (const u of uses) assert.ok(allowed.includes(u), `${f.name} uses ${u}`);
    assert.doesNotMatch(f.text, /processFrontMatter|replaceRange|replaceSelection|\bchanges\s*:|\.insert\(|dispatch\(\{\s*changes/, f.name);
    // Every path written, created or deleted is the cache file, the thumbnails folder, or a checked thumbnail name in it.
    for (const m of f.text.matchAll(/vault\.adapter\.(write|writeBinary|mkdir|remove|rmdir)\(([^,)]+)/g)) {
      assert.match(m[2].trim(), /^this\.(cachePath|thumbDir|thumbPath\(name)$/, `${f.name}: ${m[0]}`);
    }
  }
  const main = readFileSync("src/main.ts", "utf8");
  assert.match(main, /normalizePath\(`\$\{this\.manifest\.dir\}\/cache\.json`\)/);
  assert.match(main, /normalizePath\(`\$\{this\.manifest\.dir\}\/thumbnails`\)/);
  assert.match(main, /if \(!THUMB_NAME\.test\(name\)\) throw/);
});

