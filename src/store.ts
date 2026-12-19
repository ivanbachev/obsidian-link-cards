import { requestUrl } from "obsidian";
import { ALLOWED_IMAGE_TYPES, LinkMeta, clean, extractMeta, isSafeImageData, sniffImageType } from "./metadata";
import { Shrinker, THUMB_NAME, ThumbFiles, thumbName } from "./thumbs";
import { Checker, GetOptions, NetResponse, loadNodeDeps, nodeGet } from "./net";
import { isConsentWall, metaFromOembed, oembedUrlFor } from "./oembed";
import { decideFetch, decideImageFetch } from "./policy";
import { LinkCardSettings } from "./settings";
import { isWebUrl, normalizeUrl } from "./urls";

/** Sends one GET. `check` is called for the first address and, where possible, for every redirect. */
export type Transport = (url: string, check: Checker, o: GetOptions) => Promise<NetResponse>;

/** Desktop: Node with checked redirects and DNS. Mobile: Obsidian's requestUrl. */
export function defaultTransport(): Transport {
  const deps = loadNodeDeps();
  if (deps) return (url, check, o) => nodeGet(deps, url, check, o);
  return async (url, check, o) => {
    const d = check(url);
    if (!d.allowed) throw new Error(d.reason);
    const res = await requestUrl({ url: d.fetchUrl, method: "GET", headers: { Accept: o.accept }, throw: false });
    const ct = Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
    const buf = new Uint8Array(res.arrayBuffer);
    return { status: res.status, contentType: ct, body: buf.subarray(0, o.maxBytes), url: d.fetchUrl };
  };
}

/**
 * The cache file may have been edited by hand or synced from another device, so nothing in it
 * is trusted: unknown fields are dropped, text is re-cleaned, and a thumbnail must be a file name the
 * plugin itself makes (a hash), so a tampered cache can't point at any other file.
 */
export function sanitizeCache(raw: unknown): Record<string, CacheEntry> {
  const out: Record<string, CacheEntry> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [url, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isWebUrl(url) || !v || typeof v !== "object") continue;
    const e = v as Record<string, unknown>;
    const fetchedAt = typeof e.fetchedAt === "number" && isFinite(e.fetchedAt) ? e.fetchedAt : 0;
    const entry: CacheEntry = { fetchedAt };
    const m = e.meta as Record<string, unknown> | undefined;
    if (m && typeof m === "object") {
      const str = (x: unknown, n: number) => (typeof x === "string" ? clean(x, n) : undefined);
      entry.meta = {
        title: str(m.title, 200),
        description: str(m.description, 400),
        siteName: str(m.siteName, 80),
        image: typeof m.image === "string" && THUMB_NAME.test(m.image) ? m.image : undefined,
        imageBytes: typeof m.imageBytes === "number" && isFinite(m.imageBytes) && m.imageBytes > 0 ? m.imageBytes : undefined,
        imageData: typeof m.imageData === "string" && isSafeImageData(m.imageData) ? m.imageData : undefined,
      };
      if (!entry.meta.image) delete entry.meta.imageBytes;
    }
    if (entry.meta) out[url] = entry; // failures are never kept on disk
  }
  return out;
}

export interface CacheEntry {
  meta?: LinkMeta;
  fetchedAt: number;
}

export type CardState =
  | { kind: "offline"; reason: string }
  | { kind: "loading" }
  | { kind: "ready"; meta: LinkMeta }
  | { kind: "failed"; error: string };

const MAX_HTML_BYTES = 2 * 1024 * 1024;
/** The downloaded original may be this big; what is saved is shrunk to about 20-40 KB. */
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
/** Text previews are small and kept for good. Thumbnail files are capped in total; the oldest go first. */
const THUMB_BUDGET_BYTES = 50 * 1024 * 1024;
const MAX_PARALLEL = 3;

/** Fetches, caches and hands out link metadata. Cache lives in the plugin's own folder, never in your notes. */
export class MetaStore {
  private cache: Record<string, CacheEntry> = {};
  private inflight = new Map<string, Promise<void>>();
  /** Links whose fetch failed in this session. Memory only: retried once after the next restart. */
  private failures = new Map<string, string>();
  private listeners = new Map<string, Set<WeakRef<HTMLElement>>>();
  private queue: Array<() => void> = [];
  private running = 0;
  private saveTimer: number | null = null;

  constructor(
    private getSettings: () => LinkCardSettings,
    private load: () => Promise<Record<string, CacheEntry> | null>,
    private save: (data: Record<string, CacheEntry>) => Promise<void>,
    private redraw: (el: HTMLElement) => void,
    private transport: Transport = defaultTransport(),
    private thumbs: ThumbFiles | null = null,
    private shrink: Shrinker | null = null,
  ) {}

  async init() {
    this.cache = sanitizeCache(await this.load());
    void this.migrateInlineImages();
  }

  /** Before 1.8.0 thumbnails were stored inside cache.json. Move them into small files, once. */
  async migrateInlineImages() {
    const legacy = Object.entries(this.cache).filter(([, e]) => e.meta?.imageData);
    if (!legacy.length) return;
    for (const [url, e] of legacy) {
      const data = e.meta!.imageData!;
      delete e.meta!.imageData;
      try {
        const bin = atob(data.slice(data.indexOf(",") + 1));
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        const saved = await this.saveThumb(url, bytes);
        if (saved) Object.assign(e.meta!, saved);
      } catch {
        /* the text preview stays; only the picture is lost */
      }
      this.notify(url);
    }
    this.trimThumbs();
    this.scheduleSave();
  }

  /** The local address of a card's thumbnail, or undefined. */
  thumbSrc(meta: LinkMeta): string | undefined {
    if (!this.getSettings().loadImages || !this.thumbs || !meta.image || !THUMB_NAME.test(meta.image)) return undefined;
    return this.thumbs.url(meta.image);
  }

  /**
   * What a card for this URL should show right now. Each link is fetched at most once: a saved
   * preview (or a saved failure) is reused for good, with no expiry and no automatic retry.
   * The first time a card for a new link appears, this starts its one fetch; the refresh
   * button on the card is the only way to fetch it again.
   */
  stateFor(url: string): CardState {
    const s = this.getSettings();
    const entry = this.cache[url];
    if (entry?.meta) return { kind: "ready", meta: this.withoutImageIfOff(entry.meta) };
    const decision = decideFetch(url, s);
    if (!decision.allowed) return { kind: "offline", reason: decision.reason };
    if (this.inflight.has(url)) return { kind: "loading" };
    const failure = this.failures.get(url);
    if (failure) return { kind: "failed", error: failure };
    void this.requestPreview(url);
    return { kind: "loading" };
  }

  /** Is the network switch on? */
  canFetchAtAll(): boolean {
    return this.getSettings().fetchPreviews;
  }

  /** Was this link fetched before (successfully or not)? */
  has(url: string): boolean {
    return !!this.cache[url];
  }

  private withoutImageIfOff(meta: LinkMeta): LinkMeta {
    return this.getSettings().loadImages ? meta : { ...meta, image: undefined };
  }

  /** Cards register so they can be redrawn when their data arrives. Weak references: no leaks. */
  subscribe(url: string, el: HTMLElement) {
    let set = this.listeners.get(url);
    if (!set) this.listeners.set(url, (set = new Set()));
    set.add(new WeakRef(el));
  }

  private notify(url: string) {
    const set = this.listeners.get(url);
    if (!set) return;
    for (const ref of Array.from(set)) {
      const el = ref.deref();
      if (!el) set.delete(ref);
      else if (el.dataset.url === url) this.redraw(el);
    }
  }

  /**
   * Fetches a link unless it already has a saved preview, or already failed since Obsidian started.
   * A failure is kept in memory only, so the link is tried once more after the next restart.
   */
  requestPreview(url: string): Promise<void> {
    const existing = this.inflight.get(url);
    if (existing) return existing;
    if (this.cache[url] || this.failures.has(url)) return Promise.resolve();
    const p = this.limited(() => this.doFetch(url)).finally(() => {
      this.inflight.delete(url);
      this.notify(url);
    });
    this.inflight.set(url, p);
    this.notify(url);
    return p;
  }

  private limited<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.running++;
        task().then(resolve, reject).finally(() => {
          this.running--;
          this.queue.shift()?.();
        });
      };
      if (this.running < MAX_PARALLEL) run();
      else this.queue.push(run);
    });
  }

  private async doFetch(url: string): Promise<void> {
    const s = this.getSettings();
    if (!decideFetch(url, s).allowed) return; // settings changed while queued
    try {
      const oembed = oembedUrlFor(url);
      let meta: LinkMeta;
      if (oembed) {
        const res = await withTimeout(
          this.transport(oembed, (u) => decideFetch(u, s), { accept: "application/json", maxBytes: 64 * 1024, timeoutMs: TIMEOUT_MS }),
          TIMEOUT_MS + 2000,
        );
        if (res.status < 200 || res.status >= 300) throw new Error(`The site answered ${res.status}`);
        meta = metaFromOembed(new TextDecoder("utf-8", { fatal: false }).decode(res.body));
      } else {
        const res = await withTimeout(
          this.transport(url, (u) => decideFetch(u, s), {
            accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
            maxBytes: MAX_HTML_BYTES,
            timeoutMs: TIMEOUT_MS,
          }),
          TIMEOUT_MS + 2000,
        );
        if (res.status < 200 || res.status >= 300) throw new Error(`The site answered ${res.status}`);
        if (res.contentType && !/html|xml/i.test(res.contentType)) throw new Error("Not a web page");
        const html = new TextDecoder("utf-8", { fatal: false }).decode(res.body);
        meta = extractMeta(html, res.url);
        if (isConsentWall(res.url, meta.title)) throw new Error("The site showed a cookie consent page");
      }
      // Only the image itself is kept, never its address.
      const imageUrl = meta.imageUrl;
      delete meta.imageUrl;
      if (imageUrl) Object.assign(meta, await this.fetchImage(url, imageUrl, s));
      this.put(url, { meta, fetchedAt: Date.now() });
    } catch (e) {
      this.failures.set(url, clean(e instanceof Error ? e.message : "", 120) || "Could not load preview");
    }
  }

  private async fetchImage(url: string, imageUrl: string, s: LinkCardSettings): Promise<Partial<LinkMeta>> {
    if (!this.thumbs || !this.shrink || !decideImageFetch(imageUrl, s).allowed) return {};
    try {
      const res = await withTimeout(
        this.transport(imageUrl, (u) => decideImageFetch(u, s), {
          accept: "image/webp,image/png,image/jpeg,image/gif",
          maxBytes: MAX_IMAGE_BYTES + 1,
          timeoutMs: TIMEOUT_MS,
        }),
        TIMEOUT_MS + 2000,
      );
      if (res.status < 200 || res.status >= 300) return {};
      return (await this.saveThumb(url, res.body)) ?? {};
    } catch {
      return {};
    }
  }

  /** Checks the real bytes, shrinks and re-encodes the picture, and saves it as a file named by the link's hash. */
  private async saveThumb(url: string, bytes: Uint8Array): Promise<{ image: string; imageBytes: number } | null> {
    if (!this.thumbs || !this.shrink) return null;
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) return null;
    const type = sniffImageType(bytes);
    if (!type || !ALLOWED_IMAGE_TYPES.includes(type)) return null; // never SVG, never HTML
    const small = await this.shrink(bytes, type);
    if (!small || small.bytes.byteLength === 0 || small.bytes.byteLength > 512 * 1024) return null;
    const name = await thumbName(url, small.ext);
    await this.thumbs.write(name, small.bytes);
    return { image: name, imageBytes: small.bytes.byteLength };
  }


  private put(url: string, entry: CacheEntry) {
    this.cache[url] = entry;
    this.trimThumbs();
    this.scheduleSave();
  }

  /** Keeps thumbnail files under the size cap by deleting the oldest. Their text previews stay. */
  private trimThumbs() {
    const withImages = Object.values(this.cache).filter((e) => e.meta?.image);
    let total = withImages.reduce((n, e) => n + (e.meta!.imageBytes ?? 0), 0);
    if (total <= THUMB_BUDGET_BYTES) return;
    withImages.sort((a, b) => a.fetchedAt - b.fetchedAt);
    for (const e of withImages) {
      if (total <= THUMB_BUDGET_BYTES) break;
      total -= e.meta!.imageBytes ?? 0;
      void this.thumbs?.remove(e.meta!.image!);
      e.meta = { ...e.meta, image: undefined, imageBytes: undefined };
    }
  }

  /**
   * Manual cleanup: deletes the saved preview and thumbnail of every link that no note uses.
   * `used` holds every card link found in the vault. Runs only when you ask for it.
   */
  removeUnused(used: Set<string>): number {
    let removed = 0;
    for (const [url, e] of Object.entries(this.cache)) {
      if (used.has(normalizeUrl(url))) continue;
      if (e.meta?.image) void this.thumbs?.remove(e.meta.image);
      delete this.cache[url];
      removed++;
    }
    if (removed) this.scheduleSave();
    return removed;
  }

  async clear() {
    this.cache = {};
    this.failures.clear();
    await this.thumbs?.clear();
    await this.save(this.cache);
  }

  count(): number {
    return Object.keys(this.cache).length;
  }

  private scheduleSave() {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.save(this.cache);
    }, 2000);
  }

  async flush() {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
      await this.save(this.cache);
    }
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error("Timed out")), ms);
    p.then(
      (v) => { window.clearTimeout(t); resolve(v); },
      (e: unknown) => { window.clearTimeout(t); reject(e instanceof Error ? e : new Error(String(e))); },
    );
  });
}
