// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { indentCode, newCodeLine } from "../src/editor/codeblock";
import { kill, killed, moveToLine, sourceKill, sourceYank, yank } from "../src/editor/keys";
import { baseExtensions } from "../src/markdown/schema";

// jsdom kennt keine Maße; beide Editoren messen sonst auch noch nach dem Testende.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const open: { destroy(): void }[] = [];
afterEach(() => open.splice(0).forEach((e) => e.destroy()));

/** `|` markiert die Schreibmarke, `[` `]` eine Auswahl. */
function code(marked: string) {
  const text = marked.replace(/[|[\]]/g, "");
  // jsdom kennt keine Maße: das Nachscrollen zur Schreibmarke entfällt.
  const editor = new Editor({ extensions: baseExtensions(), editorProps: { handleScrollToSelection: () => true } });
  open.push(editor);
  editor.commands.setContent({ type: "doc", content: [{ type: "codeBlock", content: text ? [{ type: "text", text }] : [] }] });
  const at = (c: string) => marked.indexOf(c) + 1;
  if (marked.includes("|")) editor.commands.setTextSelection(at("|"));
  else editor.commands.setTextSelection({ from: at("["), to: at("]") - 1 });
  return editor;
}
const block = (e: Editor) => e.state.doc.firstChild!.textContent;
const marked = (e: Editor) => {
  const at = e.state.selection.head - 1;
  return block(e).slice(0, at) + "|" + block(e).slice(at);
};

beforeEach(() => Object.assign(killed, { text: "", doc: null, at: -1 }));

describe("Zeilentasten im Codeblock", () => {
  it("springt an Anfang und Ende der Zeile, nicht des Blocks", () => {
    const e = code("eins\nzw|ei\ndrei");
    moveToLine(e, false, false);
    expect(marked(e)).toBe("eins\n|zwei\ndrei");
    moveToLine(e, true, false);
    expect(marked(e)).toBe("eins\nzwei|\ndrei");
  });
  it("kommt mit leeren Zeilen und dem Blockanfang zurecht", () => {
    for (const text of ["a\n|\nb", "|abc", "|\nabc"]) {
      const e = code(text);
      moveToLine(e, false, false);
      expect(marked(e)).toBe(text);
    }
  });
  it("sammelt mehrmaliges Ctrl+K und fügt es wieder ein", () => {
    const e = code("a |bc\ndef\ng");
    kill(e, "toEnd");
    kill(e, "toEnd");
    kill(e, "toEnd");
    expect(block(e)).toBe("a \ng");
    expect(killed.text).toBe("bc\ndef");
    yank(e);
    expect(block(e)).toBe("a bc\ndef\ng");
  });
  it("löscht zum Zeilenanfang und wortweise", () => {
    const e = code("x\nshow ip route|");
    kill(e, "word");
    expect(block(e)).toBe("x\nshow ip ");
    kill(e, "toStart");
    expect(block(e)).toBe("x\n");
    expect(killed.text).toBe("show ip route");
  });
});

describe("Einrücken und Enter", () => {
  it("rückt alle berührten Zeilen ein und wieder aus", () => {
    const e = code("a[a\nbb\n]cc");
    indentCode(e, false);
    expect(block(e)).toBe("  aa\n  bb\ncc");
    indentCode(e, true);
    expect(block(e)).toBe("aa\nbb\ncc");
  });
  it("übernimmt die Einrückung", () => {
    const e = code("if x:\n    y|");
    newCodeLine(e);
    expect(marked(e)).toBe("if x:\n    y\n    |");
  });
  it("verlässt den Block nach zwei Leerzeilen am Ende", () => {
    const e = code("  a|");
    newCodeLine(e);
    newCodeLine(e);
    newCodeLine(e);
    expect(block(e)).toBe("  a");
    expect(e.state.selection.$head.parent.type.name).toBe("paragraph");
  });
});

describe("Zeilentasten im Quelltext", () => {
  it("löscht und fügt zeilenweise wieder ein", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "eins zwei\ndrei", selection: { anchor: 5 } }) });
    open.push(view);
    sourceKill(view, "toEnd");
    sourceKill(view, "toEnd");
    expect(view.state.doc.toString()).toBe("eins drei");
    sourceYank(view);
    expect(view.state.doc.toString()).toBe("eins zwei\ndrei");
  });
});
