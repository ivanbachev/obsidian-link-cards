import "./shim/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractCardUrls, extractCanvasUrls, normalizeUrl } from "../src/urls";
import { MetaStore, CacheEntry } from "../src/store";
import { drawCard } from "../src/card";
import { DEFAULT_SETTINGS } from "../src/settings";
import { memThumbs, fakeShrink } from "./shim/thumbs";

const NAME = "a".repeat(40) + ".webp";

test("the cleanup finds links by the same rules as the cards", () => {
  const note = [
    "---", "source: https://fm.example.com", "---",
    "https://kept.example.com/a",
    "[Label](https://kept.example.com/b)",
    "text with https://inline.example.com inside",
    "```", "https://code.example.com", "```",
    "    https://indented.example.com",
    "https://de.wikipedia.org/wiki/Straße",
  ].join("\n");
  assert.deepEqual([...extractCardUrls(note)].sort(), [
    "https://de.wikipedia.org/wiki/Stra%C3%9Fe", "https://kept.example.com/a", "https://kept.example.com/b",
  ]);
});

test("links in canvas text cards count; bad canvas files are ignored", () => {
  const canvas = JSON.stringify({ nodes: [
    { type: "text", text: "Read this:\n\nhttps://canvas.example.com/x" },
    { type: "link", url: "https://native-link-node.example.com" },
    { type: "file", file: "Note.md" },
  ] });
  assert.deepEqual([...extractCanvasUrls(canvas)], ["https://canvas.example.com/x"]);
  assert.equal(extractCanvasUrls("{not json").size, 0);
});

test("raw and rendered spellings of a link match", () => {
  assert.equal(normalizeUrl("https://de.wikipedia.org/wiki/Straße"), normalizeUrl("https://de.wikipedia.org/wiki/Stra%C3%9Fe"));
});

async function setup(cache: Record<string, CacheEntry>) {
  const th = memThumbs();
  let disk: any = cache;
  const store: MetaStore = new MetaStore(() => DEFAULT_SETTINGS, async () => JSON.parse(JSON.stringify(disk)), async (d) => { disk = d; },
    (el) => drawCard(store, el), async () => { throw new Error("no network in this test"); }, th.t, fakeShrink);
  await store.init();
  return { store, th, disk: () => disk };
}

test("removing unused previews deletes their text and thumbnail, and keeps used ones", async () => {
  const env = await setup({
    "https://gone.example.com/": { fetchedAt: 1, meta: { title: "Gone", image: NAME, imageBytes: 30 } },
    "https://kept.example.com/": { fetchedAt: 1, meta: { title: "Kept" } },
    "https://de.wikipedia.org/wiki/Stra%C3%9Fe": { fetchedAt: 1, meta: { title: "Straße" } },
  });
  const used = new Set(["https://kept.example.com/", normalizeUrl("https://de.wikipedia.org/wiki/Straße")]);
  assert.equal(env.store.removeUnused(used), 1);
  await env.store.flush();
  assert.deepEqual(Object.keys(env.disk()).sort(), ["https://de.wikipedia.org/wiki/Stra%C3%9Fe", "https://kept.example.com/"]);
  assert.ok(env.th.log.includes("remove " + NAME));
  assert.equal(env.store.removeUnused(used), 0, "running it again finds nothing");
});

test("nothing is cleaned up on its own: no timers, only the button and the command", async () => {
  const { readFileSync } = await import("fs");
  const main = readFileSync("src/main.ts", "utf8");
  assert.doesNotMatch(main, /setInterval|requestIdleCallback|registerInterval/);
  const calls = [...main.matchAll(/this\.removeUnused\(\)|this\.plugin\.removeUnused\(\)/g)].length;
  assert.equal(calls, 2, "one command, one settings button");
});

test("the cleanup reads notes only through read calls", async () => {
  const { readFileSync } = await import("fs");
  const main = readFileSync("src/main.ts", "utf8");
  const body = main.slice(main.indexOf("private async collectUsedLinks"), main.indexOf("async removeUnused"));
  assert.match(body, /cachedRead/);
  assert.doesNotMatch(body, /\.(modify|create|process|write|append|delete|rename|trash)\w*\(/);
});
