// Geteilte Ansicht: beide Seiten scrollen gemeinsam, Block für Block.
import type { Editor } from "@tiptap/core";
import type { EditorView } from "@codemirror/view";
import { loadMarkdown, type Context } from "../markdown/convert";

/** Wo jeder Block im Quelltext beginnt. */
export function blockOffsets(ctx: Context): number[] {
  let offset = ctx.frontmatter.length;
  return ctx.blocks.map((b) => {
    const start = offset;
    offset += b.source.length + b.gap.length;
    return start;
  });
}

/**
 * Überträgt eine Scrollposition zwischen zwei Seiten. Zwischen den Stützpunkten wird
 * gleichmäßig verteilt; Anfang und Ende liegen immer aufeinander.
 */
export function mapScroll(anchors: [number, number][], ends: [number, number], x: number): number {
  let [fromX, fromY] = [0, 0];
  for (const [ax, ay] of [...anchors, ends]) {
    // Nur vorwärts: Tabellen nebeneinander beginnen auf gleicher Höhe.
    if (ax <= fromX || ay <= fromY || ax > ends[0] || ay > ends[1]) continue;
    if (x <= ax) return fromY + ((x - fromX) / (ax - fromX)) * (ay - fromY);
    [fromX, fromY] = [ax, ay];
  }
  return ends[1];
}

export function syncScroll(left: HTMLElement, code: EditorView, right: HTMLElement, editor: Editor) {
  let cache = { text: "", offsets: [] as number[] };
  // Was wir selbst gesetzt haben, darf nicht zurückwirken.
  const own = new Map<HTMLElement, number>();

  const anchors = (): [number, number][] => {
    const text = code.state.doc.toString();
    if (cache.text !== text) cache = { text, offsets: blockOffsets(loadMarkdown(text, editor.schema).ctx) };
    const leftTop = code.documentTop - left.getBoundingClientRect().top + left.scrollTop;
    const rightTop = right.getBoundingClientRect().top - right.scrollTop;
    const out: [number, number][] = [];
    let pos = 0;
    for (let i = 0; i < Math.min(cache.offsets.length, editor.state.doc.childCount); i++) {
      const dom = editor.view.nodeDOM(pos);
      if (dom instanceof HTMLElement)
        out.push([leftTop + code.lineBlockAt(Math.min(cache.offsets[i], code.state.doc.length)).top, dom.getBoundingClientRect().top - rightTop]);
      pos += editor.state.doc.child(i).nodeSize;
    }
    return out;
  };

  const follow = (from: HTMLElement) => {
    const to = from === left ? right : left;
    const points = anchors().map(([l, r]): [number, number] => (from === left ? [l, r] : [r, l]));
    const before = to.scrollTop;
    to.scrollTop = mapScroll(points, [from.scrollHeight - from.clientHeight, to.scrollHeight - to.clientHeight], from.scrollTop);
    if (to.scrollTop !== before) own.set(to, to.scrollTop);
  };

  const scrolled = (e: Event) => {
    const el = e.currentTarget as HTMLElement;
    const set = own.get(el);
    own.delete(el);
    if (set === undefined || Math.abs(el.scrollTop - set) > 2) follow(el);
  };
  left.addEventListener("scroll", scrolled, { passive: true });
  right.addEventListener("scroll", scrolled, { passive: true });

  return {
    follow: () => follow(left),
    destroy: () => {
      left.removeEventListener("scroll", scrolled);
      right.removeEventListener("scroll", scrolled);
    },
  };
}
