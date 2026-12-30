// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { wikiLinkTo } from "../src/core/paths";
import { loadMarkdown, saveMarkdown } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

// jsdom kennt die Zwischenablage-Ereignisse nicht.
globalThis.ClipboardEvent ??= class extends Event {} as any;
globalThis.DragEvent ??= class extends Event {} as any;

describe("Notizen verlinken", () => {
  it("baut den Link zur Notiz", () => {
    expect(wikiLinkTo("A/LISP Tutorial.md", ["A/LISP Tutorial.md"])).toBe("[[LISP Tutorial]]");
    expect(wikiLinkTo("A/x.md", ["A/x.md", "B/x.md"])).toBe("[[A/x|x]]");
    expect(wikiLinkTo("C#.md", ["C#.md"])).toBeNull();
  });

  it("macht eingefügten Text zum Link", async () => {
    const editor = new Editor({ extensions: baseExtensions() });
    const { ctx } = loadMarkdown("", editor.schema);
    editor.view.pasteText("Siehe [[LISP Tutorial]] dazu");
    await new Promise((r) => setTimeout(r, 20));
    expect(editor.getJSON().content![0].content!.map((n) => n.type)).toEqual(["text", "wikiLink", "text"]);
    expect(saveMarkdown(editor.state.doc, ctx)).toBe("Siehe [[LISP Tutorial]] dazu\n");
  });
});
