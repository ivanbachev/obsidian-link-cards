import { setIcon } from "obsidian";
import { MetaStore } from "./store";
import { displayHost, displayPath, isWebUrl } from "./urls";

/**
 * Builds a card element. Everything is created with DOM APIs and textContent, never by parsing markup,
 * so nothing a web page returns can inject markup or scripts into Obsidian.
 */
export function createCard(store: MetaStore, url: string, label: string | undefined, onEdit?: () => void): HTMLElement {
  const el = createDiv({ cls: "plc-card" });
  el.dataset.url = url;
  // A link written as [https://site/page](https://site/page) has the address as its label: treat it as no label,
  // so the page's own title is shown.
  if (label && !isAddressLike(label, url)) el.dataset.label = label;
  if (onEdit) editHandlers.set(el, onEdit);
  store.subscribe(url, el);
  drawCard(store, el);
  return el;
}

export function drawCard(store: MetaStore, el: HTMLElement) {
  const url = el.dataset.url ?? "";
  const label = el.dataset.label;
  if (!isWebUrl(url)) return;

  const state = store.stateFor(url);
  const meta = state.kind === "ready" ? state.meta : undefined;
  const host = displayHost(url);

  el.empty();
  el.dataset.state = state.kind;

  const link = el.createEl("a", {
    cls: "plc-main",
    attr: { href: url, rel: "noopener noreferrer nofollow", target: "_blank", "aria-label": `Open ${url}` },
  });
  link.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.open(url, "_blank", "noopener,noreferrer");
  });
  link.title = url;

  const body = link.createDiv({ cls: "plc-body" });
  body.createDiv({ cls: "plc-title", text: label ?? meta?.title ?? titleFromUrl(url) });
  const subtitle = label && meta?.title && meta.title !== label ? meta.title : undefined;
  const desc = meta?.description ?? subtitle;
  if (desc) body.createDiv({ cls: "plc-desc", text: desc });

  const site = body.createDiv({ cls: "plc-site" });
  site.createSpan({ cls: "plc-host", text: meta?.siteName ? `${meta.siteName} · ${host}` : host });
  // No status text on the card (no "The site answered 403", "preview skipped" or "loading…"):
  // just the title and the site. The reason a preview is missing is only in the hover tooltip.
  if (state.kind === "offline") site.setAttr("title", `No preview: ${state.reason}`);
  if (state.kind === "failed") site.setAttr("title", `No preview: ${state.error}`);

  // The thumbnail is a small file in the plugin's folder, shown by its local address only.
  const src = meta ? store.thumbSrc(meta) : undefined;
  if (src) {
    const thumb = link.createDiv({ cls: "plc-thumb" });
    const img = thumb.createEl("img", { attr: { src, alt: "", loading: "lazy", draggable: "false" } });
    img.addEventListener("error", () => thumb.remove()); // file deleted by hand: just no picture
  }

  // The whole card is the link: no buttons. There is deliberately no refresh: a saved preview is final.
  // In live preview only, an "edit" button like Obsidian's own callouts (</> at the top right, on hover).
  const onEdit = editHandlers.get(el);
  if (onEdit) {
    const edit = el.createDiv({ cls: "edit-block-button plc-edit", attr: { "aria-label": "Edit this link", role: "button", tabindex: "0" } });
    setIcon(edit, "code-2");
    const go = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      onEdit();
    };
    edit.addEventListener("click", go);
    edit.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") go(e);
    });
  }
}

const editHandlers = new WeakMap<HTMLElement, () => void>();

function titleFromUrl(url: string): string {
  const path = displayPath(url);
  if (!path) return displayHost(url);
  const segs = path.split("/").filter(Boolean);
  const last = segs.pop() ?? "";
  // An opaque ID (e.g. a YouTube channel ID) makes a poor title: say what it is and where.
  const opaque = last.length >= 10 && /^[A-Za-z0-9_-]+$/.test(last) && /\d/.test(last) && !/[-_]/.test(last);
  if (opaque) return segs.length ? `${segs[segs.length - 1]} · ${displayHost(url)}` : displayHost(url);
  const words = last.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[-_+]+/g, " ").trim();
  return words && !/^\d+$/.test(words) ? words : displayHost(url) + path;
}

/** Is this label just the address written out (with or without https://, www. or a trailing slash)? */
export function isAddressLike(label: string, url: string): boolean {
  const norm = (x: string) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  return norm(label) === norm(url) || isWebUrl(label.trim());
}
