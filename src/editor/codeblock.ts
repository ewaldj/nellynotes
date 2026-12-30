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
