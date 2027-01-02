// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { loadMarkdown, serializeBlock } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const schema = getSchema(baseExtensions());
const table = "| Typ | Code |\n| --- | ---- |\n| 0   | 0    |\n| 3   | 1    |";

const first = (markdown: string) => loadMarkdown(markdown, schema).doc.child(0);
const shaded = (markdown: string) => {
  const node = first(markdown);
  return Array.from({ length: node.childCount }, (_, i) => node.child(i).attrs.shade);
};

describe("Eingefärbte Tabellenzeilen", () => {
  it("bleiben nach dem Speichern und Laden", () => {
    for (const comment of ["<!-- zeilen: 1,3 -->", "<!-- spalten: 100,0; zeilen: 1,3 -->"]) {
      const node = first(`${comment}\n${table}\n`);
      expect(node.type.name).toBe("table");
      expect(shaded(`${comment}\n${table}\n`)).toEqual([true, false, true]);
      expect(serializeBlock(node).split("\n")[0]).toBe(comment);
    }
  });

  it("lässt Tabellen ohne Angabe und alte Breitenkommentare wie bisher", () => {
    expect(shaded(`${table}\n`)).toEqual([false, false, false]);
    expect(serializeBlock(first(`<!-- spalten: 100,0 -->\n${table}\n`)).split("\n")[0]).toBe("<!-- spalten: 100,0 -->");
  });

  it("merkt sich die Breite der Tabelle", () => {
    for (const comment of ["<!-- breite: 50% -->", "<!-- breite: 33%; spalten: 100,0; zeilen: 2 -->"]) {
      const node = first(`${comment}\n${table}\n`);
      expect(node.attrs.share).toBe(Number(comment.match(/\d+/)![0]));
      expect(serializeBlock(node).split("\n")[0]).toBe(comment);
    }
  });
});
