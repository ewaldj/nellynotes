// Suchen und Ersetzen innerhalb der geöffneten Notiz.
import { t } from "../i18n";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { h } from "../ui/dom";

interface State { query: string; index: number; matches: { from: number; to: number }[] }
const key = new PluginKey<State>("find");

function matches(doc: PMNode, query: string) {
  const out: State["matches"] = [];
  if (!query) return out;
  const needle = query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Ein Zeichen je Nicht-Text-Knoten, damit die Positionen stimmen.
    let text = "";
    node.forEach((c) => (text += c.isText ? c.text : "\uFFFC"));
    const hay = text.toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length });
    return false;
  });
  return out;
}

export const findExtension = Extension.create({
  name: "find",
  addProseMirrorPlugins: () => [
    new Plugin<State>({
      key,
      state: {
        init: () => ({ query: "", index: 0, matches: [] }),
        apply(tr, value) {
          const meta = tr.getMeta(key) as Partial<State> | undefined;
          if (!meta && !tr.docChanged) return value;
          const next = { ...value, ...meta };
          next.matches = matches(tr.doc, next.query);
          next.index = next.matches.length ? ((next.index % next.matches.length) + next.matches.length) % next.matches.length : 0;
          return next;
        },
      },
      props: {
        decorations(state) {
          const s = key.getState(state)!;
          return DecorationSet.create(state.doc, s.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === s.index ? "found current" : "found" })));
        },
      },
    }),
  ],
});

export function findBar(editor: Editor) {
  const query = h("input", { placeholder: t("Suchen"), "aria-label": t("Suchen in der Notiz") });
  const replacement = h("input", { placeholder: t("Ersetzen durch"), "aria-label": t("Ersetzen durch") });
  const count = h("span", { class: "count" });
  const state = () => key.getState(editor.state)!;

  const set = (meta: Partial<State>) => {
    editor.view.dispatch(editor.state.tr.setMeta(key, meta));
    const s = state();
    count.textContent = s.query ? `${s.matches.length ? s.index + 1 : 0}/${s.matches.length}` : "";
    const m = s.matches[s.index];
    if (m) {
      const node = editor.view.domAtPos(m.from).node;
      (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "center" });
    }
  };
  const step = (d: number) => set({ index: state().index + d });
  const replaceOne = () => {
    const s = state();
    const m = s.matches[s.index];
    if (!m) return;
    const tr = editor.state.tr.insertText(replacement.value, m.from, m.to);
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, m.from + replacement.value.length)));
    set({});
  };
  const replaceAll = () => {
    const tr = editor.state.tr;
    // Von hinten nach vorn, damit die Positionen gültig bleiben.
    for (const m of [...state().matches].reverse()) tr.insertText(replacement.value, m.from, m.to);
    editor.view.dispatch(tr);
    set({});
  };
  // Holt den Fokus nur zurück, wenn er in der Suchleiste lag; sonst würde er z. B. dem Titel entzogen.
  const close = () => {
    const focused = bar.contains(document.activeElement);
    bar.hidden = true;
    set({ query: "" });
    if (focused) editor.commands.focus();
  };
  const replaceRow = h("div", {}, replacement, h("button", { onclick: replaceOne }, t("Ersetzen")), h("button", { onclick: replaceAll }, t("Alle")));
  const bar = h("div", { class: "findbar", hidden: true },
    h("div", {}, query, count,
      h("button", { title: t("Vorheriger Treffer"), onclick: () => step(-1) }, "↑"),
      h("button", { title: t("Nächster Treffer"), onclick: () => step(1) }, "↓"),
      h("button", { title: t("Schließen"), onclick: close }, "✕")),
    replaceRow);
  query.addEventListener("input", () => set({ query: query.value, index: 0 }));
  bar.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "Enter") {
      e.preventDefault();
      if (e.target === replacement) replaceOne();
      else step(e.shiftKey ? -1 : 1);
    }
  });

  return {
    element: bar,
    open(replace: boolean) {
      bar.hidden = false;
      replaceRow.hidden = !replace;
      const { from, to } = editor.state.selection;
      const selected = editor.state.doc.textBetween(from, to);
      if (selected) query.value = selected;
      set({ query: query.value });
      query.select();
    },
    close,
  };
}
