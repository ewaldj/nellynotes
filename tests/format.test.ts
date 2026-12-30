import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { loadMarkdown, saveMarkdown, serializeBlock } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const schema = getSchema(baseExtensions());
const load = (md: string) => loadMarkdown(md, schema);
const rewrite = (md: string) => {
  const out: string[] = [];
  load(md).doc.forEach((n) => out.push(serializeBlock(n)));
  return out.join("\n\n") + "\n";
};

describe("Gestaltung", () => {
  const cases = [
    'Ein <span style="color:rgb(217,48,37)">**roter** Text</span> hier.\n',
    '<span style="font-size:20px;font-family:Georgia, serif">groß</span>\n',
    'Mit <mark style="background:rgb(255,230,90)">Marker</mark> und <mark>ohne Farbe</mark>.\n',
    "H<sub>2</sub>O und x<sup>2</sup> und <u>unterstrichen</u>\n",
    "<!-- absatz: center -->\nMitte\n",
    "<!-- absatz: right einzug=2 -->\n## Rechts\n",
    "<!-- absatz: einzug=1 -->\n![Bild](a.png)\n",
    '| A                                       |\n| --------------------------------------- |\n| <span style="color:rgb(0,0,0)">x</span> |\n',
  ];

  it.each(cases)("wird gelesen und gleich zurückgeschrieben: %s", (md) => {
    const { doc } = load(md);
    expect(JSON.stringify(doc.toJSON())).not.toMatch(/rawBlock|rawInline/);
    expect(rewrite(md)).toBe(md);
  });

  it("liest Farben auch mit Leerzeichen und als #-Wert", () => {
    const { doc, ctx } = load('<span style="color: #c00;">rot</span>\n');
    expect(doc.child(0).child(0).marks[0].attrs.color).toBe("#c00");
    expect(saveMarkdown(doc, ctx)).toBe('<span style="color: #c00;">rot</span>\n');
  });

  it("lässt unbekanntes HTML unverändert", () => {
    const md = 'Ein <span class="x">fremder <span style="color:red">Text</span></span> bleibt.\n';
    const { doc, ctx } = load(md);
    expect(saveMarkdown(doc, ctx)).toBe(md);
    expect(rewrite(md)).toBe(md);
  });

  it("speichert eine neue Ausrichtung als Kommentar", () => {
    const { doc, ctx } = load("# Titel\n\nText\n");
    const changed = doc.copy(doc.content.replaceChild(1, schema.nodes.paragraph.create({ align: "justify" }, schema.text("Text"))));
    expect(saveMarkdown(changed, ctx)).toBe("# Titel\n\n<!-- absatz: justify -->\nText\n");
  });
});

describe("PDF", () => {
  it("übernimmt Farbe, Marker, Hochstellung, Ausrichtung und Einzug", async () => {
    const { DEFAULT_PDF, toPdfDefinition } = await import("../src/export/pdfdoc");
    const { doc } = load('<!-- absatz: center einzug=1 -->\n<span style="color:rgb(217,48,37);font-size:2em">A</span><mark>B</mark><sup>2</sup>\n');
    const [paragraph] = toPdfDefinition(doc, "T", new Map(), DEFAULT_PDF).content;
    expect(paragraph.alignment).toBe("center");
    expect(paragraph.margin[0]).toBe(22);
    expect(paragraph.text[0]).toMatchObject({ color: "#d93025", fontSize: 22 });
    expect(paragraph.text[1].background).toBe("#ffe864");
    expect(paragraph.text[2].sup).toBe(true);
  });
});
