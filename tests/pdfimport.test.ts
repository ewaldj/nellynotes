// @vitest-environment jsdom
// Erzeugt PDFs mit pdfmake und liest sie wieder ein.
import { getSchema } from "@tiptap/core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { toMarkdown } from "../src/import/convert";
import { pdfToBody, readPdf } from "../src/import/pdf";
import { baseExtensions } from "../src/markdown/schema";

const require = createRequire(import.meta.url);
const schema = getSchema(baseExtensions());

async function importPdf(content: any[], extra: object = {}) {
  const maker = require("pdfmake/build/pdfmake");
  const dir = require.resolve("dejavu-fonts-ttf/package.json").replace("package.json", "ttf/");
  maker.addVirtualFileSystem({ "s.ttf": readFileSync(dir + "DejaVuSans.ttf").toString("base64") });
  maker.addFonts({ S: { normal: "s.ttf", bold: "s.ttf", italics: "s.ttf", bolditalics: "s.ttf" } });
  const data: Uint8Array = await maker.createPdf({ content, defaultStyle: { font: "S", fontSize: 11 }, ...extra }).getBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const { pages } = await readPdf(doc, pdfjs.OPS, false);
  const body = pdfToBody(document.implementation.createHTMLDocument(), pages);
  return toMarkdown({ title: "t", body, resolve: async () => null, extra: [], meta: {} }, schema, async () => "");
}

const long = "Dieser Satz ist absichtlich lang, damit er im PDF auf mehrere Zeilen umbricht. ".repeat(3).trim();

describe("PDF-Import", () => {
  it("erkennt Überschriften, Absätze, Listen und Links", async () => {
    const md = await importPdf([
      { text: "Große Überschrift", fontSize: 22, margin: [0, 0, 0, 10] },
      { text: long, margin: [0, 0, 0, 12] },
      { stack: ["• erster Punkt", "• zweiter Punkt"], margin: [0, 0, 0, 12] },
      { stack: ["Kurze Zeile", "15:39"], margin: [0, 0, 0, 12] },
      { ol: ["eins", "zwei"], margin: [0, 0, 0, 12] },
      { text: [{ text: "Siehe " }, { text: "https://example.org/x", link: "https://example.org/x" }] },
    ]);
    expect(md).toContain("# Große Überschrift");
    expect(md).toContain(long);
    expect(md).toMatch(/1\. eins\n2\. zwei/);
    expect(md).toContain("Siehe <https://example.org/x>");
    expect(md).toContain("- erster Punkt\n- zweiter Punkt");
    expect(md).toContain("Kurze Zeile\n\n15:39");
  });

  it("stellt Tabellen mit umgebrochenen Zellen wieder her", async () => {
    const md = await importPdf([
      { text: "Software", margin: [0, 0, 0, 14] },
      {
        table: {
          widths: [70, 90, 180],
          body: [
            ["Titel", "Funktion", "URL"],
            ["ICE", "Menu bar management tool", "https://example.org/ice"],
            ["Duck", "SCP / FTP Client", "https://example.org/duck"],
            ["iTerm2", "Terminal program", "https://example.org/iterm"],
          ],
        },
        layout: { paddingTop: () => 6, paddingBottom: () => 6 },
      },
      { text: "Danach normaler Text.", margin: [0, 24, 0, 0] },
    ]);
    expect(md).toMatch(/\| Titel\s*\| Funktion\s*\| URL\s*\|/);
    expect(md).toMatch(/\| ICE\s*\| Menu bar management tool\s*\| <https:\/\/example\.org\/ice>\s*\|/);
    expect(md).toMatch(/\| iTerm2\s*\| Terminal program\s*\|/);
    expect(md).toContain("\nDanach normaler Text.");
    expect(md.match(/^\|/gm)!.length).toBe(5);
  });

  it("lässt Seitenzahlen weg", async () => {
    const md = await importPdf(
      [{ text: "Seite eins", pageBreak: "after" }, { text: "Seite zwei", pageBreak: "after" }, "Seite drei"],
      { footer: (n: number) => ({ text: `Seite ${n} von 3`, alignment: "center" }) },
    );
    expect(md).toBe("Seite eins\n\nSeite zwei\n\nSeite drei\n");
  });
});
