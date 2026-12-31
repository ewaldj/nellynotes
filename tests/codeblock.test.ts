// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { toggleCodeBlock } from "../src/editor/codeblock";
import { loadMarkdown, saveMarkdown } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

function open(md: string) {
  const editor = new Editor({ extensions: baseExtensions() });
  editors.push(editor);
  const { doc, ctx } = loadMarkdown(md, editor.schema);
  editor.commands.setContent(doc.toJSON());
  return { editor, markdown: () => saveMarkdown(editor.state.doc, ctx) };
}

/** Markiert vom Anfang des ersten bis zum Ende des zweiten Textstücks. */
function select(editor: Editor, from: string, to: string) {
  let a = 0;
  let b = 0;
  editor.state.doc.descendants((n, pos) => {
    if (n.isText && n.text!.includes(from)) a ||= pos + n.text!.indexOf(from);
    if (n.isText && n.text!.includes(to)) b = pos + n.text!.indexOf(to) + to.length;
  });
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, a, b)));
}

describe("Codeblock aus mehreren Zeilen", () => {
  it("macht aus markierten Absätzen genau einen Block", () => {
    const { editor, markdown } = open("Vorher\n\nip access-list extended X\n\nremark BGP\n\ndeny   ip any 10.0.0.0\n\nNachher\n");
    select(editor, "ip access", "10.0.0.0");
    expect(toggleCodeBlock(editor)).toBe(true);
    expect(markdown()).toBe("Vorher\n\n```\nip access-list extended X\nremark BGP\ndeny   ip any 10.0.0.0\n```\n\nNachher\n");
  });

  it("macht den Block wieder zu einzelnen Zeilen", () => {
    const { editor, markdown } = open("```\neins\nzwei\n```\n");
    select(editor, "eins", "eins");
    toggleCodeBlock(editor);
    expect(markdown()).toBe("eins\n\nzwei\n");
  });

  it("fasst eine Liste zu einem Block zusammen", () => {
    const { editor, markdown } = open("- eins\n- zwei\n\nRest\n");
    select(editor, "eins", "zwei");
    toggleCodeBlock(editor);
    expect(markdown()).toBe("```\neins\nzwei\n```\n\nRest\n");
  });

  it("nimmt alles, wenn alles markiert ist", () => {
    const { editor, markdown } = open("a\n\nb\n");
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)));
    toggleCodeBlock(editor);
    expect(markdown()).toBe("```\na\nb\n```\n");
  });

  it("verwirft keine Bilder", () => {
    const { editor, markdown } = open("a ![x](x.png)\n\nb\n");
    select(editor, "a", "b");
    expect(toggleCodeBlock(editor)).toBe(false);
    expect(markdown()).toBe("a ![x](x.png)\n\nb\n");
  });
});
