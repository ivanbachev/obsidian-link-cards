// Turns a fetched HTML page into the few plain-text fields a card shows.
// DOMParser builds an inert document: no scripts run, no images, styles or frames load.

export interface LinkMeta {
  title?: string;
  description?: string;
  siteName?: string;
  /** Absolute https URL of the preview image the page advertises. Only used if images are allowed. */
  imageUrl?: string;
  /** File name of the saved thumbnail in the plugin's thumbnails folder. */
  image?: string;
  /** Size of that file in bytes, for the size cap. */
  imageBytes?: number;
  /** Old (before 1.8.0) inline thumbnail, only read once to move it into a file. */
  imageData?: string;
}

const MAX_TITLE = 200;
const MAX_DESC = 400;

export function extractMeta(html: string, pageUrl: string, parser: DOMParser = new DOMParser()): LinkMeta {
  const doc = parser.parseFromString(html, "text/html");

  const meta = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const el = doc.querySelector(`meta[property="${key}"], meta[name="${key}"]`);
      const v = el?.getAttribute("content");
      if (v && v.trim()) return v;
    }
    return undefined;
  };

  const title = meta("og:title", "twitter:title") ?? doc.querySelector("title")?.textContent ?? undefined;
  const description = meta("og:description", "twitter:description", "description");
  const siteName = meta("og:site_name", "application-name");
  const rawImage = meta("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src");

  let imageUrl: string | undefined;
  if (rawImage) {
    try {
      const abs = new URL(rawImage.trim(), pageUrl);
      if (abs.protocol === "https:") imageUrl = abs.toString();
    } catch {
      /* ignore malformed image URLs */
    }
  }

  return {
    title: clean(title, MAX_TITLE),
    description: clean(description, MAX_DESC),
    siteName: clean(siteName, 80),
    imageUrl,
  };
}

/** Collapses whitespace, removes control characters and caps the length. Output is plain text only. */
export function clean(s: string | undefined | null, max: number): string | undefined {
  if (!s) return undefined;
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

/** Image types that are safe to show from a data: URL. SVG is excluded on purpose. */
export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** A data: URL for a raster image in base64 and nothing else. Anything else is never shown. */
export function isSafeImageData(s: string): boolean {
  return /^data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/.test(s) && s.length < 700_000;
}

/** Checks the file's first bytes rather than trusting the server's Content-Type. */
export function sniffImageType(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 &&
      b[8] === 0x61 && b[9] === 0x76 && b[10] === 0x69 && b[11] === 0x66) return "image/avif";
  return null;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}
