export const requested: string[] = [];
export function setIcon(el: HTMLElement, name: string) { el.dataset.icon = name; }
export async function requestUrl(o: { url: string }) {
  requested.push(o.url);
  const html = `<title>T</title><meta property="og:description" content="D"><meta property="og:image" content="https://cdn.example.com/i.png">`;
  if (o.url.includes("cdn")) {
    const b = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0]);
    return { status: 200, headers: { "content-type": "image/png" }, arrayBuffer: b.buffer };
  }
  return { status: 200, headers: { "Content-Type": "text/html" }, arrayBuffer: new TextEncoder().encode(html).buffer };
}

import { StateField } from "@codemirror/state";
export const livePreviewField = StateField.define<boolean>({ create: () => true, update: (v) => v });
export { livePreviewField as editorLivePreviewField };
