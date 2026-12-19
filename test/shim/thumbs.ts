import type { ThumbFiles, Shrinker } from "../../src/thumbs";

/** In-memory stand-in for the thumbnails folder. */
export function memThumbs() {
  const files = new Map<string, Uint8Array>();
  const log: string[] = [];
  const t: ThumbFiles = {
    write: async (n, b) => { files.set(n, b); log.push("write " + n); },
    remove: async (n) => { files.delete(n); log.push("remove " + n); },
    clear: async () => { files.clear(); log.push("clear"); },
    url: (n) => `app://local/vault/.obsidian/plugins/private-link-cards/thumbnails/${n}`,
  };
  return { t, files, log };
}

/** Pretends to shrink: returns 30 bytes of "webp". */
export const fakeShrink: Shrinker = async () => ({ bytes: new Uint8Array(30).fill(7), ext: "webp" });
