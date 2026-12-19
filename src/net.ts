// The plugin's only network code. Two transports, one contract:
//  - Desktop: Node's own http/https with every redirect re-checked and every DNS answer checked
//    in the same lookup the connection uses (so DNS rebinding cannot slip in between).
//    It has no cookie jar and sends no cookies, Referer or credentials.
//  - Mobile: Obsidian's requestUrl (Node is not available there). It follows redirects on its own.

import type { FetchDecision } from "./policy";
import { isPrivateHost } from "./urls";

export interface NetResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
  /** Final address after redirects. */
  url: string;
}

export interface GetOptions {
  accept: string;
  maxBytes: number;
  timeoutMs: number;
}

export type Checker = (url: string) => FetchDecision;

export const MAX_REDIRECTS = 5;
// A common desktop browser string: many sites (Medium, Cloudflare-fronted blogs) refuse unknown
// clients, and a common string also makes these requests blend in rather than stand out.
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

type LookupCb = (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;
type Resolver = (host: string, cb: (err: Error | null, addrs?: { address: string; family: number }[]) => void) => void;

/**
 * A DNS lookup for Node's sockets that refuses private answers. Because Node connects to exactly
 * the address this returns, a name cannot resolve to a public IP for the check and a private one
 * for the connection.
 */
export function makeSafeLookup(resolve: Resolver) {
  return (hostname: string, options: unknown, cb: LookupCb) => {
    if (typeof options === "function") {
      cb = options as LookupCb;
      options = {};
    }
    const all = !!(options && typeof options === "object" && (options as { all?: boolean }).all);
    resolve(hostname, (err, addrs) => {
      if (err) return cb(err);
      if (!addrs || addrs.length === 0) return cb(new Error("No address found"));
      const bad = addrs.find((a) => isPrivateHost(a.address));
      if (bad) return cb(new Error("Site resolves to a private network address"));
      if (all) cb(null, addrs);
      else cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

interface NodeDeps {
  http: typeof import("http");
  https: typeof import("https");
  zlib: typeof import("zlib");
  lookup: ReturnType<typeof makeSafeLookup>;
}

export function loadNodeDeps(): NodeDeps | null {
  try {
    // Only present on desktop. Kept as plain require so the bundler leaves Node built-ins external.
    const http = require("http") as typeof import("http");
    const https = require("https") as typeof import("https");
    const zlib = require("zlib") as typeof import("zlib");
    const dns = require("dns") as typeof import("dns");
    if (!https?.request || !dns?.lookup) return null;
    const lookup = makeSafeLookup((host, cb) => dns.lookup(host, { all: true, order: "verbatim" }, (e, a) => cb(e, a)));
    return { http, https, zlib, lookup };
  } catch {
    return null;
  }
}

/** GET with manual redirects: every hop goes through `check` again. */
export async function nodeGet(deps: NodeDeps, url: string, check: Checker, o: GetOptions): Promise<NetResponse> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const d = check(current);
    if (!d.allowed) throw new Error(hop === 0 ? d.reason : `Redirect refused: ${d.reason}`);
    const res = await nodeOnce(deps, d.fetchUrl, o);
    if ("redirect" in res) {
      current = new URL(res.redirect, d.fetchUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects");
}

function nodeOnce(deps: NodeDeps, url: string, o: GetOptions): Promise<NetResponse | { redirect: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "https:" ? deps.https : deps.http;
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname.replace(/^\[|\]$/g, ""),
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: "GET",
        agent: false, // fresh connection: no shared sockets, no proxy, no session state
        lookup: deps.lookup as never,
        timeout: o.timeoutMs,
        headers: {
          Accept: o.accept,
          "Accept-Encoding": "gzip, deflate, br",
          "Accept-Language": "en",
          "User-Agent": USER_AGENT,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const loc = res.headers.location;
        if (status >= 300 && status < 400 && loc) {
          res.resume();
          req.destroy();
          return done(() => resolve({ redirect: loc }));
        }
        let stream: NodeJS.ReadableStream = res;
        const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
        if (enc === "gzip" || enc === "x-gzip") stream = res.pipe(deps.zlib.createGunzip());
        else if (enc === "deflate") stream = res.pipe(deps.zlib.createInflate());
        else if (enc === "br") stream = res.pipe(deps.zlib.createBrotliDecompress());
        const chunks: Uint8Array[] = [];
        let size = 0;
        const finish = () =>
          done(() => {
            req.destroy();
            const body = new Uint8Array(size);
            let off = 0;
            for (const c of chunks) {
              body.set(c.subarray(0, size - off), off);
              off += Math.min(c.length, size - off);
            }
            resolve({ status, contentType: String(res.headers["content-type"] ?? ""), body, url });
          });
        stream.on("data", (c: Uint8Array) => {
          // Stops reading at the limit, also for compressed bombs: we count decompressed bytes.
          const room = o.maxBytes - size;
          if (room <= 0) return;
          const piece = c.length > room ? c.subarray(0, room) : c;
          chunks.push(piece);
          size += piece.length;
          if (size >= o.maxBytes) finish();
        });
        stream.on("end", finish);
        stream.on("error", (e: Error) => done(() => reject(e)));
      },
    );
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", (e) => done(() => reject(e)));
    req.end();
  });
}
