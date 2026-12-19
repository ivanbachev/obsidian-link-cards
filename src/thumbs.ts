// Thumbnails: shrunk to card size, re-encoded (which drops EXIF, GPS and other hidden metadata)
// and saved as small files in the plugin's own folder: .obsidian/plugins/private-link-cards/thumbnails/
// They are shown from that local file only, never loaded from the web.

/** Where thumbnail files live, and how they are shown. Implemented with Obsidian's vault adapter in main.ts. */
export interface ThumbFiles {
  write(name: string, bytes: Uint8Array): Promise<void>;
  remove(name: string): Promise<void>;
  /** Deletes the whole thumbnails folder. */
  clear(): Promise<void>;
  /** A local resource URL for the file (app:// on desktop), never a web address. */
  url(name: string): string;
}

/** Decodes an image and re-encodes it small. Returns null if it can't. */
export type Shrinker = (bytes: Uint8Array, type: string) => Promise<{ bytes: Uint8Array; ext: "webp" | "jpg" } | null>;

/** Only names the plugin itself makes: a hash and an extension. Anything else (e.g. "../x") is ignored. */
export const THUMB_NAME = /^[0-9a-f]{40}\.(webp|jpg)$/;

export const THUMB_MAX_W = 400; // 2x the widest thumbnail on a card
export const THUMB_MAX_H = 300;
/** Refuse to decode anything bigger than this many pixels (a tiny file can claim huge dimensions). */
export const MAX_PIXELS = 40_000_000;

/** File name for a link's thumbnail: SHA-256 of the link, so names reveal nothing and never collide. */
export async function thumbName(url: string, ext: "webp" | "jpg"): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 40)}.${ext}`;
}

/** Reads width and height from the file header, without decoding. Null if unknown. */
export function imageSize(b: Uint8Array, type: string): { w: number; h: number } | null {
  const u16be = (i: number) => (b[i] << 8) | b[i + 1];
  const u16le = (i: number) => b[i] | (b[i + 1] << 8);
  const u24le = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const u32be = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (type === "image/png" && b.length >= 24) return { w: u32be(16), h: u32be(20) };
  if (type === "image/gif" && b.length >= 10) return { w: u16le(6), h: u16le(8) };
  if (type === "image/webp" && b.length >= 30) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === "VP8X") return { w: u24le(24) + 1, h: u24le(27) + 1 };
    if (kind === "VP8 ") return { w: u16le(26) & 0x3fff, h: u16le(28) & 0x3fff };
    if (kind === "VP8L") {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (type === "image/jpeg") {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      const len = u16be(i + 2);
      // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { w: u16be(i + 7), h: u16be(i + 5) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** Shrinks with the app's own image decoder and a canvas. Used inside Obsidian. */
export const canvasShrinker: Shrinker = async (bytes, type) => {
  const size = imageSize(bytes, type);
  if (!size || size.w < 1 || size.h < 1 || size.w * size.h > MAX_PIXELS) return null;
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type }));
    const scale = Math.min(1, THUMB_MAX_W / bmp.width, THUMB_MAX_H / bmp.height);
    const canvas = createEl("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const encode = (t: string, q: number) => new Promise<Blob | null>((r) => canvas.toBlob(r, t, q));
    let out = await encode("image/webp", 0.78);
    let ext: "webp" | "jpg" = "webp";
    if (!out || out.type !== "image/webp") {
      out = await encode("image/jpeg", 0.82);
      ext = "jpg";
    }
    if (!out || (ext === "jpg" && out.type !== "image/jpeg")) return null;
    return { bytes: new Uint8Array(await out.arrayBuffer()), ext };
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
};
