import { MarkdownPostProcessor } from "obsidian";
import { createCard } from "./card";
import { MetaStore } from "./store";
import { isWebUrl } from "./urls";

/**
 * Reading view: swaps the rendered HTML only. The note's Markdown is never read for writing,
 * so turning the plugin off simply brings the plain links back.
 */
export function readingViewProcessor(store: MetaStore, enabled: () => boolean): MarkdownPostProcessor {
  return (el) => {
    if (!enabled()) return;
    for (const p of Array.from(el.querySelectorAll("p"))) {
      if (p.closest("table, blockquote, li, .callout, pre, code, .frontmatter, .metadata-container, .math")) continue;
      replaceParagraph(store, p);
    }
  };
}

type Segment = { nodes: Node[]; link?: { url: string; label?: string } };

/** Splits a paragraph at <br> and turns each line that is only an external link into a card. */
function replaceParagraph(store: MetaStore, p: HTMLParagraphElement) {
  const segments: Segment[] = [{ nodes: [] }];
  for (const node of Array.from(p.childNodes)) {
    if (node instanceof HTMLElement && node.tagName === "BR") segments.push({ nodes: [] });
    else segments[segments.length - 1].nodes.push(node);
  }

  let any = false;
  for (const seg of segments) {
    const meaningful = seg.nodes.filter((n) => !(n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()));
    if (meaningful.length !== 1) continue;
    const a = meaningful[0];
    if (!(a instanceof HTMLAnchorElement) || !a.classList.contains("external-link")) continue;
    if (a.querySelector("img, svg")) continue;
    const url = a.getAttribute("href") ?? "";
    if (!isWebUrl(url)) continue;
    const text = a.textContent?.trim() ?? "";
    seg.link = { url, label: text && text !== url ? text : undefined };
    any = true;
  }
  if (!any) return;

  const frag = createFragment();
  let buffer: Node[] = [];
  const flush = () => {
    if (!buffer.length) return;
    const np = createEl("p");
    buffer.forEach((n) => np.appendChild(n));
    frag.appendChild(np);
    buffer = [];
  };
  for (const seg of segments) {
    if (seg.link) {
      flush();
      frag.appendChild(createCard(store, seg.link.url, seg.link.label));
    } else {
      if (buffer.length) buffer.push(createEl("br"));
      buffer.push(...seg.nodes);
    }
  }
  flush();
  p.replaceWith(frag);
}
