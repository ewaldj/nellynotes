// Am Mac gewohnte Zeilentasten: Ctrl+A/E/K/U/W/Y, je Zeile statt je Block.
// Ctrl+B/F/P/N/D/H/T bringen Editor und System schon selbst mit.
import { Extension, type Editor } from "@tiptap/core";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { Prec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";

/** Gemeinsam für Notiz und Quelltext. */
export const killed = { text: "", doc: null as unknown, at: -1 };

/** Direkt aufeinanderfolgendes Löschen sammelt sich an. */
function keep(before: unknown, head: number, text: string, backward: boolean, after: unknown, at: number) {
  const more = killed.doc === before && killed.at === head;
  killed.text = !more ? text : backward ? text + killed.text : killed.text + text;
  killed.doc = after;
  killed.at = at;
}

/** Länge des Worts samt Leerraum am Ende von `text`. */
export const wordBefore = (text: string) => /\S*\s*$/.exec(text)![0].length;

/** Grenzen der Zeile um die Schreibmarke: im Codeblock bis zum Umbruch, sonst bis zum Absatzende. */
function lineAt(editor: Editor) {
  const { $head, head } = editor.state.selection;
  if (!$head.parent.isTextblock) return null;
  // Jedes Element im Text belegt genau ein Zeichen, so bleiben die Positionen gleich.
  const text = $head.parent.textBetween(0, $head.parent.content.size, undefined, (n) => (n.type.name === "hardBreak" ? "\n" : "\ufffc"));
  const offset = $head.parentOffset;
  const from = text.lastIndexOf("\n", offset - 1) + 1;
  const next = text.indexOf("\n", offset);
  const to = next < 0 ? text.length : next;
  const start = $head.start();
  return { head, text, offset, start, from: start + (offset ? from : 0), to: start + to };
}

export function moveToLine(editor: Editor, end: boolean, extend: boolean): boolean {
  const line = lineAt(editor);
  if (!line) return false;
  const to = end ? line.to : line.from;
  const { state, view } = editor;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, extend ? state.selection.anchor : to, to)).scrollIntoView());
  return true;
}

function remove(editor: Editor, from: number, to: number, backward: boolean) {
  const { state, view } = editor;
  if (from === to) return;
  const text = state.doc.textBetween(from, to, "\n", (n) => (n.type.name === "hardBreak" ? "\n" : ""));
  const tr = state.tr.delete(from, to).scrollIntoView();
  keep(state.doc, state.selection.head, text, backward, tr.doc, tr.mapping.map(from));
  view.dispatch(tr);
}

export function kill(editor: Editor, what: "toEnd" | "toStart" | "word"): boolean {
  const line = lineAt(editor);
  if (!line) return false;
  const { from, to, empty } = editor.state.selection;
  if (!empty) remove(editor, from, to, false);
  else if (what === "toStart") remove(editor, line.from, line.head, true);
  else if (what === "word") remove(editor, line.head - wordBefore(line.text.slice(line.from - line.start, line.offset)), line.head, true);
  else if (line.head < line.to) remove(editor, line.head, line.to, false);
  else if (line.offset < line.text.length) remove(editor, line.head, line.head + 1, false);
  else {
    // Am Absatzende den folgenden Absatz heranholen.
    const { state, view } = editor;
    const next = Selection.findFrom(state.doc.resolve(state.selection.$head.after()), 1, true);
    if (next && next.$head.parent.isTextblock && next.$head.parent.type === state.selection.$head.parent.type) {
      const tr = state.tr.delete(line.head, next.from).scrollIntoView();
      keep(state.doc, line.head, "\n", false, tr.doc, line.head);
      view.dispatch(tr);
    }
  }
  return true;
}

export function yank(editor: Editor): boolean {
  const { state, view } = editor;
  if (!killed.text) return true;
  if (state.selection.$head.parent.type.spec.code || !killed.text.includes("\n")) view.dispatch(state.tr.insertText(killed.text).scrollIntoView());
  else view.pasteText(killed.text);
  return true;
}

export const macKeys = Extension.create({
  name: "macKeys",
  // Vor der Standardbelegung, die an den Anfang des ganzen Blocks springt.
  priority: 1100,
  addKeyboardShortcuts() {
    return {
      "Ctrl-a": () => moveToLine(this.editor, false, false),
      "Ctrl-e": () => moveToLine(this.editor, true, false),
      "Ctrl-Shift-a": () => moveToLine(this.editor, false, true),
      "Ctrl-Shift-e": () => moveToLine(this.editor, true, true),
      "Ctrl-k": () => kill(this.editor, "toEnd"),
      "Ctrl-u": () => kill(this.editor, "toStart"),
      "Ctrl-w": () => kill(this.editor, "word"),
      "Ctrl-y": () => yank(this.editor),
    };
  },
});

/** Dasselbe für den Quelltext; Ctrl+A/E und die Cursortasten kann CodeMirror selbst. */
export function sourceKill(view: EditorView, what: "toEnd" | "toStart" | "word"): boolean {
  const { from, to, head, empty } = view.state.selection.main;
  const line = view.state.doc.lineAt(head);
  let a = from;
  let b = to;
  if (empty && what === "toStart") a = line.from;
  else if (empty && what === "word") a = head - wordBefore(line.text.slice(0, head - line.from));
  else if (empty) b = head < line.to ? line.to : Math.min(line.to + 1, view.state.doc.length);
  if (a === b) return true;
  const before = view.state.doc;
  const text = view.state.sliceDoc(a, b);
  view.dispatch({ changes: { from: a, to: b }, selection: { anchor: a }, scrollIntoView: true, userEvent: "delete" });
  keep(before, head, text, what !== "toEnd", view.state.doc, a);
  return true;
}

export function sourceYank(view: EditorView): boolean {
  if (killed.text) view.dispatch(view.state.replaceSelection(killed.text), { scrollIntoView: true, userEvent: "input.paste" });
  return true;
}

export const sourceMacKeys = Prec.high(keymap.of([
  { key: "Ctrl-k", run: (v) => sourceKill(v, "toEnd") },
  { key: "Ctrl-u", run: (v) => sourceKill(v, "toStart") },
  { key: "Ctrl-w", run: (v) => sourceKill(v, "word") },
  { key: "Ctrl-y", run: sourceYank },
]));
