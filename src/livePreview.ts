import { syntaxTree } from "@codemirror/language";
import { EditorState, Range, StateEffect, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { createCard } from "./card";
import { MetaStore } from "./store";
import { findSkippedLines, matchStandaloneLink } from "./urls";

// Skipped-line map per document version. Text objects are immutable, so this is a safe cache.
const skippedCache = new WeakMap<Text, boolean[]>();
function skippedLines(doc: Text): boolean[] {
  let s = skippedCache.get(doc);
  if (!s) {
    const lines: string[] = [];
    for (const l of doc.iterLines()) lines.push(l);
    s = findSkippedLines(lines);
    skippedCache.set(doc, s);
  }
  return s;
}

/** Dispatched when settings change so open editors redraw their cards. */
export const refreshCards = StateEffect.define<null>();

class CardWidget extends WidgetType {
  constructor(private store: MetaStore, readonly url: string, readonly label: string | undefined) {
    super();
  }

  eq(other: CardWidget) {
    return other.url === this.url && other.label === this.label;
  }

  toDOM(view: EditorView): HTMLElement {
    // Like Obsidian's callouts: the </> button puts the cursor into the source, so the raw link shows.
    // Moving onto the line with the arrow keys does the same.
    const card: HTMLElement = createCard(this.store, this.url, this.label, () => {
      const pos = view.posAtDOM(card);
      const line = view.state.doc.lineAt(Math.min(pos, view.state.doc.length));
      view.dispatch({ selection: { anchor: line.to } });
      view.focus();
    });
    card.addClass("plc-in-editor");
    return card;
  }

  ignoreEvent() {
    return true; // clicks on the card are handled by the card itself
  }
}

/** Lines in code blocks, front matter, math, comments or HTML are never turned into cards. */
function isInsideSkippedBlock(state: EditorState, from: number, to: number): boolean {
  let skip = false;
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (/codeblock|frontmatter|math|comment|html|inline-code|code/i.test(node.name)) {
        skip = true;
        return false;
      }
    },
  });
  return skip;
}

export function livePreviewExtension(store: MetaStore, enabled: () => boolean) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(u: ViewUpdate) {
        const refreshed = u.transactions.some((t) => t.effects.some((e) => e.is(refreshCards)));
        const modeChanged = u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false);
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || refreshed || modeChanged) {
          this.decorations = this.build(u.view);
        }
      }

      build(view: EditorView): DecorationSet {
        if (!enabled() || !view.state.field(editorLivePreviewField, false)) return Decoration.none;
        const out: Range<Decoration>[] = [];
        const sel = view.state.selection;
        const skipped = skippedLines(view.state.doc);
        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            const match = matchStandaloneLink(line.text);
            // Two independent checks: our own text scan, then the editor's syntax tree.
            if (match && !skipped[line.number - 1]) {
              const start = line.from + match.start;
              const end = line.from + match.end;
              const cursorOnLine = view.hasFocus && sel.ranges.some((r) => r.from <= line.to && r.to >= line.from);
              if (!cursorOnLine && !isInsideSkippedBlock(view.state, line.from, line.to)) {
                out.push(
                  Decoration.replace({ widget: new CardWidget(store, match.url, match.label) }).range(start, end),
                );
              }
            }
            if (line.to + 1 > view.state.doc.length) break;
            pos = line.to + 1;
          }
        }
        return Decoration.set(out, true);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
