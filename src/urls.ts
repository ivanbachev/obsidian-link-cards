// Pure helpers for deciding which links become cards and which URLs may be fetched.
// No Obsidian imports here, so this file can be unit tested in plain Node.

/** Only these schemes are ever turned into cards or opened. */
export function isWebUrl(raw: string): boolean {
  const u = parseUrl(raw);
  return !!u && (u.protocol === "https:" || u.protocol === "http:");
}

export function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

export interface StandaloneLink {
  url: string;
  /** Text the author wrote for a [text](url) link, if any. */
  label?: string;
  /** Offsets of the link inside the line (for the editor). */
  start: number;
  end: number;
}

const BARE_URL = /^(\s*)(<?)(https?:\/\/[^\s<>]+)(>?)\s*$/i;
const MD_LINK = /^(\s*)\[([^\]\n]*)\]\((<?)(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)(>?)(?:\s+"[^"\n]*")?\)\s*$/i;

/**
 * Returns the link if the whole line is a single external link, either a bare URL,
 * an <autolink>, or a [label](url) Markdown link. Anything else (text around the link,
 * images, wikilinks) returns null and is left alone.
 */
export function matchStandaloneLink(line: string): StandaloneLink | null {
  // Four spaces or a tab of indentation can make an indented code block: never card those.
  if (/^( {4,}|\t| {0,3}\t)/.test(line)) return null;
  let m = BARE_URL.exec(line);
  if (m) {
    const [, lead, open, url, close] = m;
    if ((open === "<") !== (close === ">")) return null;
    const cleaned = stripTrailingPunctuation(url);
    if (cleaned !== url || !isWebUrl(cleaned)) return null;
    return { url: cleaned, start: lead.length, end: line.trimEnd().length };
  }
  m = MD_LINK.exec(line);
  if (m) {
    const [, lead, label, , url] = m;
    // "![alt](url)" is an image, not a link; the regex already requires "[" at line start after spaces.
    if (!isWebUrl(url)) return null;
    return { url, label: label.trim() || undefined, start: lead.length, end: line.trimEnd().length };
  }
  return null;
}

function stripTrailingPunctuation(url: string): string {
  return url.replace(/[.,;:!?'"]+$/, "");
}

/**
 * True for hosts that point at your own machine, your local network or other non-public
 * address space. The plugin refuses to contact these, so a note can never make it probe your
 * router, NAS, intranet or a cloud metadata endpoint. Used both on the hostname in the link
 * and on every address DNS returns for it (desktop).
 */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (h === "") return true;
  const v4 = parseIPv4(h);
  if (v4) return isPrivateV4(v4);
  if (h.includes(":")) {
    const v6 = parseIPv6(h);
    return v6 ? isPrivateV6(v6) : true; // anything that looks like IPv6 but does not parse is refused
  }
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (/\.(local|lan|home|internal|intranet|corp|private|localdomain|home\.arpa|in-addr\.arpa|ip6\.arpa|onion|test|invalid|example)$/.test(h)) return true;
  if (!h.includes(".")) return true; // single-label names like "router" or "nas"
  if (/^[\d.]+$/.test(h) || /^0x/i.test(h)) return true; // odd numeric forms that are not a plain IPv4
  return false;
}

function parseIPv4(h: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((x) => x <= 255) ? o : null;
}

function isPrivateV4([a, b, c]: number[]): boolean {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||  // carrier-grade NAT
    (a === 169 && b === 254) ||            // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224                               // multicast, reserved, broadcast
  );
}

/** Parses an IPv6 address into eight 16-bit groups. Returns null if it is not valid. */
export function parseIPv6(h: string): number[] | null {
  let addr = h.split("%")[0];
  let tail: number[] = [];
  const v4tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(addr);
  if (v4tail) {
    const v4 = parseIPv4(v4tail[1]);
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    addr = addr.slice(0, -v4tail[1].length);
    if (addr.endsWith(":") && !addr.endsWith("::")) addr = addr.slice(0, -1);
  }
  const parts = addr.split("::");
  if (parts.length > 2) return null;
  const grp = (s: string) => (s === "" ? [] : s.split(":"));
  const head = grp(parts[0]);
  const rest = parts.length === 2 ? grp(parts[1]) : [];
  const valid = (x: string) => /^[0-9a-f]{1,4}$/.test(x);
  if (![...head, ...rest].every(valid)) return null;
  const known = head.length + rest.length + tail.length;
  if (parts.length === 1 && known !== 8) return null;
  if (parts.length === 2 && known > 7) return null;
  const zeros = new Array<number>(8 - known).fill(0);
  return [...head.map((x) => parseInt(x, 16)), ...zeros, ...rest.map((x) => parseInt(x, 16)), ...tail];
}

function isPrivateV6(g: number[]): boolean {
  const embedded = (hi: number, lo: number) => isPrivateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (g.slice(0, 6).every((x) => x === 0)) return true;                                   // ::, ::1, ::a.b.c.d
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return embedded(g[6], g[7]); // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;                                      // NAT64: can reach any IPv4
  if (g[0] === 0x2002) return embedded(g[1], g[2]);                                       // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true;                                         // Teredo
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                                    // documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;             // discard
  if ((g[0] & 0xfe00) === 0xfc00) return true;                                            // unique local
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;              // link/site local
  if ((g[0] & 0xff00) === 0xff00) return true;                                            // multicast
  return false;
}

export const DEFAULT_TRACKING_PARAMS = [
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
  "fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "igsh", "igshid",
  "si", "ref_src", "_hsenc", "_hsmi", "yclid", "twclid",
];

/** Removes tracking parameters from the URL that gets fetched. The note itself is untouched. */
export function stripTracking(raw: string, extra: string[] = []): string {
  const u = parseUrl(raw);
  if (!u) return raw;
  const drop = new Set([...DEFAULT_TRACKING_PARAMS, ...extra].map((p) => p.toLowerCase()));
  for (const key of Array.from(u.searchParams.keys())) {
    if (drop.has(key.toLowerCase()) || key.toLowerCase().startsWith("utm_")) u.searchParams.delete(key);
  }
  return u.toString();
}

/** Does the hostname match an entry such as "example.com" (also matches sub.example.com)? */
export function hostMatches(hostname: string, patterns: string[]): boolean {
  const h = hostname.toLowerCase().replace(/^www\./, "");
  return patterns.some((p) => {
    const q = p.trim().toLowerCase().replace(/^\*\./, "").replace(/^www\./, "");
    return !!q && (h === q || h.endsWith("." + q));
  });
}

export function displayHost(raw: string): string {
  const u = parseUrl(raw);
  return u ? u.hostname.replace(/^www\./, "") : raw;
}

export function displayPath(raw: string): string {
  const u = parseUrl(raw);
  if (!u) return "";
  const path = decodeSafe(u.pathname).replace(/\/$/, "");
  return path === "" ? "" : path;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}


/**
 * Marks every line that is front matter, a fenced code block, a math block or a %% comment %%.
 * This is a plain text scan, independent of the editor's parser, so it works even before the
 * editor has finished parsing a long note. Index i is true when line i (0-based) must be skipped.
 */
export function findSkippedLines(lines: string[]): boolean[] {
  const skip = new Array<boolean>(lines.length).fill(false);
  let i = 0;

  // Front matter: "---" on the very first line, closed by "---" or "...".
  if (lines.length && /^---\s*$/.test(lines[0])) {
    let end = -1;
    for (let j = 1; j < lines.length; j++) {
      if (/^(---|\.\.\.)\s*$/.test(lines[j])) { end = j; break; }
    }
    if (end !== -1) {
      for (let j = 0; j <= end; j++) skip[j] = true;
      i = end + 1;
    }
  }

  let fence: { char: string; len: number } | null = null;
  let math = false;
  let comment = false;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      skip[i] = true;
      const close = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) fence = null;
      continue;
    }
    if (math) {
      skip[i] = true;
      if (/\$\$\s*$/.test(line)) math = false;
      continue;
    }
    if (comment) {
      skip[i] = true;
      if (line.includes("%%")) comment = false;
      continue;
    }
    // Fences may sit inside lists or quotes, so allow a "> " or list prefix before them.
    const open = /^(?:\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s*)(`{3,}|~{3,})/.exec(line);
    // A backtick fence's info text may not contain backticks (CommonMark), e.g. ```inline``` is not a fence.
    if (open && !(open[1][0] === "`" && line.slice(open.index + open[0].length).includes("`"))) {
      skip[i] = true;
      fence = { char: open[1][0], len: open[1].length };
      continue;
    }
    const t = line.trim();
    if (t.startsWith("$$")) {
      skip[i] = true;
      math = !(t.length > 2 && t.endsWith("$$"));
      continue;
    }
    if (t.startsWith("%%")) {
      skip[i] = true;
      comment = !(t.length > 2 && t.slice(2).includes("%%"));
      continue;
    }
  }
  return skip;
}

const SECRET_PARAMS = /^(token|access_token|id_token|refresh_token|auth|authorization|api_key|apikey|secret|password|pass|pwd|sig|signature|otp|sessionid|jwt|ticket|nonce|x-amz-signature|x-amz-credential|x-goog-signature)$/i;
/** OAuth callbacks carry ?code=… together with ?state=… */
const OAUTH_PAIR = (q: URLSearchParams) => q.has("code") && q.has("state");
/** A whole path segment that performs an action when opened. Words inside a readable slug don't count. */
const RISKY_SEGMENT = /^(unsubscribe|logout|log-out|signout|sign-out|reset|reset-password|password-reset|resetpassword|verify|verify-email|email-verification|confirm|confirm-email|confirmation|activate|activation|magic|magic-link|magiclink|invite|invitation|accept-invite|oauth|oauth2|callback|approve|opt-out|optout)$/i;

/**
 * Links that are likely private or that do something when opened: signed or token links,
 * password reset, unsubscribe, invite, login callbacks. Fetching those could leak a secret to
 * logs or even trigger the action, so the plugin never fetches them.
 *
 * Public ID-style addresses (YouTube channel and video IDs, Google Docs, Notion, Spotify,
 * Figma) are not treated as secrets: the ID is only sent to the site that issued it.
 */
export function looksSensitive(raw: string): boolean {
  const u = parseUrl(raw);
  if (!u) return true;
  for (const key of Array.from(u.searchParams.keys())) if (SECRET_PARAMS.test(key)) return true;
  if (OAUTH_PAIR(u.searchParams)) return true;
  if (decodeSafe(u.pathname).split("/").some((seg) => RISKY_SEGMENT.test(seg))) return true;
  return false;
}

/** One spelling per address, so a link typed raw and the same link as Obsidian renders it (percent-encoded) match. */
export function normalizeUrl(raw: string): string {
  const u = parseUrl(raw);
  return u ? u.href : raw;
}

/**
 * Every link in a note's text that would be shown as a card, by the same rules as the cards:
 * alone on its line, outside front matter, code, math and comments. Read-only.
 */
export function extractCardUrls(text: string): Set<string> {
  const lines = text.split(/\r?\n/);
  const skip = findSkippedLines(lines);
  const out = new Set<string>();
  lines.forEach((line, i) => {
    if (skip[i]) return;
    const m = matchStandaloneLink(line);
    if (m) out.add(normalizeUrl(m.url));
  });
  return out;
}

/** Links in the text cards of an Obsidian Canvas file (.canvas JSON). Invalid JSON gives none. */
export function extractCanvasUrls(json: string): Set<string> {
  const out = new Set<string>();
  try {
    const data = JSON.parse(json) as { nodes?: Array<{ type?: unknown; text?: unknown }> };
    for (const n of Array.isArray(data?.nodes) ? data.nodes : []) {
      if (n && n.type === "text" && typeof n.text === "string") extractCardUrls(n.text).forEach((u) => out.add(u));
    }
  } catch {
    /* not a canvas we can read */
  }
  return out;
}
