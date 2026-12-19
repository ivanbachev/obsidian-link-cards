import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { matchStandaloneLink, isPrivateHost, stripTracking, hostMatches } from "../src/urls";
import { decideFetch } from "../src/policy";
import { DEFAULT_SETTINGS } from "../src/settings";
import { extractMeta, clean, sniffImageType } from "../src/metadata";

test("standalone link detection", () => {
  assert.equal(matchStandaloneLink("https://example.com/a")?.url, "https://example.com/a");
  assert.equal(matchStandaloneLink("  <https://example.com>  ")?.url, "https://example.com");
  const md = matchStandaloneLink("[My page](https://example.com/x_(y))");
  assert.equal(md?.url, "https://example.com/x_(y)");
  assert.equal(md?.label, "My page");
  assert.equal(matchStandaloneLink("see https://example.com"), null);
  assert.equal(matchStandaloneLink("![img](https://example.com/a.png)"), null);
  assert.equal(matchStandaloneLink("[[Internal note]]"), null);
  assert.equal(matchStandaloneLink("javascript:alert(1)"), null);
  assert.equal(matchStandaloneLink("[x](javascript:alert(1))"), null);
  assert.equal(matchStandaloneLink("- https://example.com"), null);
  assert.equal(matchStandaloneLink("https://example.com."), null);
});

test("private hosts are recognised", () => {
  for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254",
    "[::1]", "fd00::1", "router", "nas.local", "foo.internal", "100.64.0.1", "0.0.0.0", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateHost(h), true, h);
  }
  for (const h of ["example.com", "8.8.8.8", "172.32.0.1", "github.com"]) assert.equal(isPrivateHost(h), false, h);
});

test("tracking params are stripped", () => {
  assert.equal(stripTracking("https://a.com/p?utm_source=x&id=3&fbclid=y&utm_new=1"), "https://a.com/p?id=3");
  assert.equal(stripTracking("https://a.com/p?q=1&ref=me", ["ref"]), "https://a.com/p?q=1");
});

test("domain matching", () => {
  assert.equal(hostMatches("www.github.com", ["github.com"]), true);
  assert.equal(hostMatches("gist.github.com", ["github.com"]), true);
  assert.equal(hostMatches("evilgithub.com", ["github.com"]), false);
});

test("fetch policy", () => {
  const off = { ...DEFAULT_SETTINGS, fetchPreviews: false };
  assert.equal(decideFetch("https://example.com", off).allowed, false, "switch off means offline");
  const on = DEFAULT_SETTINGS;
  assert.equal(on.fetchPreviews, true, "previews are on by default");
  const ok = decideFetch("https://example.com/a?utm_source=x#frag", on);
  assert.deepEqual(ok, { allowed: true, fetchUrl: "https://example.com/a" });
  assert.equal(decideFetch("http://example.com", on).allowed, false);
  assert.equal(decideFetch("http://example.com", { ...on, allowHttp: true }).allowed, true);
  assert.equal(decideFetch("https://192.168.0.1/admin", on).allowed, false);
  assert.equal(decideFetch("https://user:pw@example.com", on).allowed, false);
  assert.equal(decideFetch("https://example.com:8443", on).allowed, false);
  assert.equal(decideFetch("https://x.example.com", { ...on, blockedDomains: "example.com" }).allowed, false);
  assert.equal(decideFetch("https://other.com", { ...on, allowedDomains: "example.com" }).allowed, false);
  assert.equal(decideFetch("https://example.com", { ...on, allowedDomains: "example.com" }).allowed, true);
});

test("metadata extraction is plain text only", () => {
  const { window } = new JSDOM("");
  const html = `<html><head><title>Fallback</title>
    <meta property="og:title" content="  Hello\n  <b>World</b>  ">
    <meta name="description" content="A \u202edesc">
    <meta property="og:image" content="/img.png">
    <script>globalThis.pwned = true</script></head><body><img src="https://tracker.test/x.gif"></body></html>`;
  const m = extractMeta(html, "https://example.com/page", new window.DOMParser());
  assert.equal(m.title, "Hello <b>World</b>");
  assert.equal(m.description, "A desc");
  assert.equal(m.imageUrl, "https://example.com/img.png");
  assert.equal((globalThis as any).pwned, undefined);
  const insecure = extractMeta(`<meta property="og:image" content="http://x.com/a.png">`, "https://e.com", new window.DOMParser());
  assert.equal(insecure.imageUrl, undefined);
  assert.equal(clean("a".repeat(500), 10)?.length, 10);
});

test("image sniffing rejects svg and html", () => {
  assert.equal(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])), "image/png");
  assert.equal(sniffImageType(new TextEncoder().encode("<svg onload=alert(1)>")), null);
  assert.equal(sniffImageType(new TextEncoder().encode("<html>")), null);
});

import { findSkippedLines } from "../src/urls";

const NOTE = [
  "---",                                   // 0
  "source: https://fm.example.com",        // 1
  "https://fm-bare.example.com",           // 2
  "---",                                   // 3
  "https://keep1.example.com",             // 4
  "```js",                                 // 5
  "https://fenced.example.com",            // 6
  "```",                                   // 7
  "~~~~",                                  // 8
  "https://tilde.example.com",             // 9
  "```",                                   // 10  (does not close a ~~~~ fence)
  "~~~~",                                  // 11
  "> ```",                                 // 12
  "> https://quoted-fence.example.com",    // 13
  "> ```",                                 // 14
  "$$",                                    // 15
  "https://math.example.com",              // 16
  "$$",                                    // 17
  "%%",                                    // 18
  "https://comment.example.com",           // 19
  "%%",                                    // 20
  "```inline``` is not a fence",           // 21
  "[label](https://keep2.example.com)",    // 22
];

test("front matter, fences, math and comments are skipped", () => {
  const skip = findSkippedLines(NOTE);
  const cardable = NOTE.filter((l, i) => !skip[i] && matchStandaloneLink(l)).map((l) => matchStandaloneLink(l)!.url);
  assert.deepEqual(cardable, ["https://keep1.example.com", "https://keep2.example.com"]);
});

test("unclosed fence skips to the end; front matter only on line 1", () => {
  assert.deepEqual(findSkippedLines(["```", "https://a.com", "https://b.com"]), [true, true, true]);
  assert.deepEqual(findSkippedLines(["text", "---", "https://a.com", "---"]), [false, false, false, false]);
});

test("inline code and indented code never become cards", () => {
  assert.equal(matchStandaloneLink("`https://example.com`"), null);
  assert.equal(matchStandaloneLink("    https://example.com"), null);
  assert.equal(matchStandaloneLink("\thttps://example.com"), null);
  assert.equal(matchStandaloneLink("   https://example.com")?.url, "https://example.com");
});
