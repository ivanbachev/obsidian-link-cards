import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><body></body>");
const w = dom.window as any;
w.requestAnimationFrame = (f: any) => setTimeout(f, 0);
w.cancelAnimationFrame = clearTimeout;
w.HTMLElement.prototype.getClientRects = function () { return [] as any; };
w.Range.prototype.getClientRects = function () { return [] as any; };
w.Range.prototype.getBoundingClientRect = function () { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 } as any; };
Object.assign(globalThis, { window: w, document: w.document, Node: w.Node, HTMLElement: w.HTMLElement,
  HTMLAnchorElement: w.HTMLAnchorElement, DOMParser: w.DOMParser, MutationObserver: w.MutationObserver,
  requestAnimationFrame: (f: any) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout,
  getComputedStyle: w.getComputedStyle, Element: w.Element, Text: w.Text, Range: w.Range, Document: w.Document, Window: w.Window, KeyboardEvent: w.KeyboardEvent });
const P = w.HTMLElement.prototype;
function make(tag: string, o: any = {}, parent?: HTMLElement) {
  const el = w.document.createElement(tag);
  if (o.cls) el.className = o.cls;
  if (o.text) el.textContent = o.text;
  for (const [k, v] of Object.entries(o.attr ?? {})) el.setAttribute(k, String(v));
  parent?.appendChild(el);
  return el;
}
P.createEl = function (t: string, o?: any) { return make(t, o, this); };
P.createDiv = function (o?: any) { return make("div", o, this); };
P.createSpan = function (o?: any) { return make("span", o, this); };
P.empty = function () { this.replaceChildren(); };
P.setAttr = function (k: string, v: string) { this.setAttribute(k, v); };
P.addClass = function (c: string) { this.classList.add(c); };
(globalThis as any).createDiv = (o?: any) => make("div", o);
(globalThis as any).createEl = (t: string, o?: any) => make(t, o);
(globalThis as any).createFragment = () => document.createDocumentFragment();
