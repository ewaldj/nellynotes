// Markierte Zeilen werden gemeinsam zu einem Codeblock, und wieder zurück zu Zeilen.
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";

const leafText = (node: PMNode) =>
  node.type.name === "hardBreak" ? "\n" : node.type.name === "wikiLink" ? `[[${node.attrs.target}]]` : node.type.name === "rawInline" ? node.attrs.value : "";

/** Liefert false, wenn die Markierung Bilder enthält, die dabei verloren gingen. */
export function toggleCodeBlock(editor: Editor): boolean {
  const { state } = editor;
  const { $from, $to } = state.selection;
  const code = state.schema.nodes.codeBlock;

  if ($from.parent.type === code && $from.sameParent($to)) {
    const lines = $from.parent.textContent.split("\n");
    const paragraphs = lines.map((line) => state.schema.nodes.paragraph.create(null, line ? state.schema.text(line) : null));
    const tr = state.tr.replaceWith($from.before(), $from.after(), paragraphs);
    editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve($from.before() + 1))));
    editor.view.focus();
    return true;
  }

  let range = $from.blockRange($to);
  // In Listen oder Zitaten darf teils kein Codeblock stehen: dann den ganzen äußeren Block nehmen.
  if (range && !range.parent.canReplaceWith(range.startIndex, range.endIndex, code))
    range = $from.blockRange($to, (node) => node === state.doc);
  if (!range) return editor.commands.toggleCodeBlock();

  let images = false;
  state.doc.nodesBetween(range.start, range.end, (node) => void (node.type.name === "image" && (images = true)));
  if (images) return false;
  const text = state.doc.textBetween(range.start, range.end, "\n", leafText);
  const block = code.create(null, text ? state.schema.text(text) : null);
  const tr = state.tr.replaceWith(range.start, range.end, block);
  editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(range.start + block.nodeSize - 1), -1)));
  editor.view.focus();
  return true;
}

const INDENT = "  ";

/** Tab und Shift+Tab im Codeblock: rückt alle berührten Zeilen ein oder aus. */
export function indentCode(editor: Editor, back: boolean): boolean {
  const { state } = editor;
  const { $from, $to, empty } = state.selection;
  if ($from.parent.type.name !== "codeBlock" || !$from.sameParent($to)) return false;
  if (empty && !back) {
    editor.view.dispatch(state.tr.insertText(INDENT));
    return true;
  }
  const text = $from.parent.textContent;
  const start = $from.start();
  const tr = state.tr;
  let at = text.lastIndexOf("\n", $from.parentOffset - 1) + 1;
  if (!$from.parentOffset) at = 0;
  // Endet die Markierung am Zeilenanfang, bleibt diese Zeile unberührt.
  const end = empty ? $to.parentOffset : $to.parentOffset - 1;
  while (at <= end) {
    const pos = tr.mapping.map(start + at, -1);
    if (!back) tr.insertText(INDENT, pos);
    else {
      const spaces = /^(\t| {0,2})/.exec(text.slice(at))![0].length;
      if (spaces) tr.delete(pos, pos + spaces);
    }
    const next = text.indexOf("\n", at);
    if (next < 0) break;
    at = next + 1;
  }
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** Enter im Codeblock behält die Einrückung; zwei Leerzeilen am Ende führen hinaus. */
export function newCodeLine(editor: Editor): boolean {
  const { state } = editor;
  const { $from, empty, from } = state.selection;
  if ($from.parent.type.name !== "codeBlock") return false;
  const text = $from.parent.textContent;
  const trailing = /\n[ \t]*\n[ \t]*$/.exec(text);
  if (empty && $from.parentOffset === text.length && trailing) {
    editor.view.dispatch(state.tr.delete(from - trailing[0].length, from));
    return editor.commands.exitCode();
  }
  const before = text.slice(0, $from.parentOffset);
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const indent = /^[ \t]*/.exec(line)![0];
  const tr = state.tr.insertText("\n" + indent);
  // Eine Zeile nur aus Leerraum bleibt wirklich leer zurück.
  if (empty && line && line === indent) tr.delete(from - line.length, from);
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}
