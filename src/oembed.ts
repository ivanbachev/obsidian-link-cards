// Some sites hide their page metadata behind a cookie-consent wall for visitors without cookies
// (YouTube does this in the EU). For those, ask the same site's public oEmbed endpoint instead:
// still only the linked site is contacted, and the answer is plain JSON.

import { clean, LinkMeta } from "./metadata";
import { parseUrl } from "./urls";

const YT_ID = /^[A-Za-z0-9_-]{6,20}$/;

/** The oEmbed address for a YouTube video, short, live stream or playlist link; null for anything else. */
export function oembedUrlFor(raw: string): string | null {
  const u = parseUrl(raw);
  if (!u || u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.|music\.)/, "");
  let canonical: string | null = null;
  if (host === "youtu.be") {
    const id = u.pathname.slice(1).split("/")[0];
    if (YT_ID.test(id)) canonical = `https://www.youtube.com/watch?v=${id}`;
  } else if (host === "youtube.com") {
    const v = u.searchParams.get("v");
    const list = u.searchParams.get("list");
    const m = /^\/(shorts|live|embed)\/([^/]+)/.exec(u.pathname);
    if (u.pathname === "/watch" && v && YT_ID.test(v)) canonical = `https://www.youtube.com/watch?v=${v}`;
    else if (m && YT_ID.test(m[2])) canonical = `https://www.youtube.com/watch?v=${m[2]}`;
    else if (u.pathname === "/playlist" && list && /^[A-Za-z0-9_-]{10,64}$/.test(list)) canonical = `https://www.youtube.com/playlist?list=${list}`;
  }
  return canonical ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(canonical)}` : null;
}

/** Reads an oEmbed JSON answer. Only known fields, only strings, cleaned like page text. */
export function metaFromOembed(json: string): LinkMeta {
  let o: unknown;
  try {
    o = JSON.parse(json);
  } catch {
    throw new Error("Unreadable answer");
  }
  if (!o || typeof o !== "object") throw new Error("Unreadable answer");
  const r = o as Record<string, unknown>;
  const str = (x: unknown, n: number) => (typeof x === "string" ? clean(x, n) : undefined);
  const title = str(r.title, 200);
  if (!title) throw new Error("No title in answer");
  const author = str(r.author_name, 100);
  let imageUrl: string | undefined;
  const thumb = str(r.thumbnail_url, 500);
  if (thumb && parseUrl(thumb)?.protocol === "https:") imageUrl = thumb;
  return {
    title,
    description: author ? `by ${author}` : undefined,
    siteName: str(r.provider_name, 80) ?? "YouTube",
    imageUrl,
  };
}

/** True when a page is a cookie-consent wall rather than the page that was linked. */
export function isConsentWall(finalUrl: string, title: string | undefined): boolean {
  const host = parseUrl(finalUrl)?.hostname ?? "";
  return /^consent\./i.test(host) || /^before you continue/i.test(title ?? "");
}
