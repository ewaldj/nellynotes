import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { loadMarkdown, saveMarkdown, serializeBlock } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const schema = getSchema(baseExtensions());
const load = (md: string) => loadMarkdown(md, schema);

/** Hängt einen Absatz an – das Dokument gilt damit als geändert. */
function append(md: string, text = "Neu"): string {
  const { doc, ctx } = load(md);
  const p = schema.nodes.paragraph.create(null, schema.text(text));
  return saveMarkdown(doc.copy(doc.content.addToEnd(p)), ctx);
}

/** Schreibt jeden Block neu, als wäre er bearbeitet worden. */
const rewrite = (md: string) => {
  const out: string[] = [];
  load(md).doc.forEach((n) => out.push(serializeBlock(n)));
  return out.join("\n\n") + "\n";
};

const types = (md: string) => load(md).doc.toJSON().content.map((n: any) => n.type);

const SAMPLES: Record<string, string> = {
  "eigenwillige Schreibweise": "Titel\n=====\n\n*   eins\n*   zwei\n\n__fett__ und _kursiv_\n",
  "Tabelle ohne Ausrichtung": "|a|b|\n|-|-|\n|1|2|\n",
  "HTML und Kommentare": '<div class="x">\n  <p>hi</p>\n</div>\n\n<!-- Notiz an mich -->\n\nText <span style="color:red">rot</span>.\n',
  Skript: "<script>alert(1)</script>\n",
  "Fußnoten und Referenzen": "Siehe[^1] und [hier][ref].\n\n[^1]: Die Fußnote.\n\n[ref]: https://example.org \"Titel\"\n",
  Mathe: "Inline $a^2$ und\n\n$$\n\\int x\n$$\n",
  Frontmatter: "---\ntags: [a, b]\nfremd: ja\n---\n\n# H\n",
  "Code mit Zusatzangaben": '```js title="x.js"\nconst a = 1;\n```\n',
  "Mermaid, Einrückung, Tilde": "```mermaid\ngraph TD; A-->B\n```\n\n    eingerückt\n\n~~~\ntilde\n~~~\n",
  "CRLF und BOM": "\uFEFF# A\r\n\r\nb  \r\nc\r\n",
  "ohne Zeilenumbruch am Ende": "Hallo",
  "führende Leerzeilen": "\n\n# A\n\n\n\nB\n",
  Unicode: "# Überschrift 🎉 日本語\n\nZeile mit\numbrochenem Text und Nbsp\u00a0hier.\n",
  "gemischte Aufgabenliste": "- [ ] a\n- b\n",
  leer: "",
};

describe("Öffnen verändert nichts", () => {
  for (const [name, md] of Object.entries(SAMPLES)) {
    it(name, () => {
      const { doc, ctx } = load(md);
      expect(saveMarkdown(doc, ctx)).toBe(md);
    });
  }
});

describe("Bearbeiten lässt andere Blöcke byte-genau", () => {
  for (const [name, md] of Object.entries(SAMPLES)) {
    it(name, () => {
      const out = append(md);
      const keep = md.replace(/[\r\n]+$/, "");
      expect(out.startsWith(keep)).toBe(true);
      expect(out).toContain("Neu");
    });
  }
});

describe("Neu geschriebene Blöcke behalten ihre Bedeutung", () => {
  for (const [name, md] of Object.entries(SAMPLES)) {
    if (name === "Frontmatter") continue;
    it(name, () => {
      const once = rewrite(md.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
      expect(rewrite(once)).toBe(once);
    });
  }
});

describe("Darstellung im Editor", () => {
  it("unterstützte Elemente bleiben bearbeitbar", () => {
    const md = [
      "# H",
      "**fett** *kursiv* ~~weg~~ <u>unter</u> `code` [Link](https://a.at) [[Andere Notiz|so]] #tag",
      "- a\n- b\n  - c",
      "1. eins\n\n2. zwei",
      "- [ ] offen\n- [x] fertig",
      "> Zitat",
      "---",
      "```python\nprint(1)\n```",
      "| a | b |\n| :-- | --: |\n| 1 | x<br>y |",
      "![Bild](attachments/N/a%20b.png)",
      '<img src="attachments/N/a.png" alt="x" width="300">',
      "<!-- pagebreak -->",
      "[Datei.pdf](attachments/N/Datei.pdf)",
    ].join("\n\n");
    expect(types(md)).not.toContain("rawBlock");
    expect(types(rewrite(md))).toEqual(types(md));
  });

  it("nicht Darstellbares wird zum Markdown-Block", () => {
    for (const md of ["<div>x</div>", "Siehe[^1]\n\n[^1]: x", "- [ ] a\n- b", "$$\nx\n$$"]) {
      expect(types(md)).toContain("rawBlock");
    }
  });

  it("getippte Sonderzeichen werden nicht zu Markdown", () => {
    for (const text of ["# kein Titel", "1. keine Liste", "*kein kursiv*", "<b>kein HTML</b>", "[x](y)", "a | b"]) {
      const out = append("", text);
      const { doc } = load(out);
      expect(doc.childCount).toBe(1);
      expect(doc.child(0).type.name).toBe("paragraph");
      expect(doc.textContent).toBe(text);
    }
  });

  it("Leerraum am Absatzende wird nicht als Entität gespeichert", () => {
    expect(append("", "Ende ")).toBe("Ende\n");
    expect(append("", "  Anfang")).toBe("Anfang\n");
  });

  it("Bildausrichtung bleibt erhalten", () => {
    const md = '<img src="a.png" width="200" align="left"> Text daneben.\n\n<img src="b.png" align="center">\n';
    expect(types(md)).toEqual(["paragraph", "paragraph"]);
    const out = rewrite(md);
    expect(out).toContain('<img src="a.png" width="200" align="left">');
    expect(out).toContain('<img src="b.png" align="center">');
    expect(rewrite(out)).toBe(out);
  });

  it("Checkbox abhaken ändert nur diese Liste", () => {
    const { doc, ctx } = load("Titel\n=====\n\n- [ ] a\n");
    const list = doc.child(1);
    const item = list.child(0).type.create({ checked: true }, list.child(0).content);
    const changed = doc.copy(doc.content.replaceChild(1, list.copy(list.content.replaceChild(0, item))));
    expect(saveMarkdown(changed, ctx)).toBe("Titel\n=====\n\n- [x] a\n");
  });
});

describe("Spaltenbreiten", () => {
  const schema = getSchema(baseExtensions());
  const md = "Vor\n\n<!-- spalten: 120,0 -->\n| a | b |\n| - | - |\n| 1 | 2 |\n\nNach\n";

  it("liest sie in die Tabelle und lässt die Datei unverändert", () => {
    const { doc, ctx } = loadMarkdown(md, schema);
    expect(doc.child(1).type.name).toBe("table");
    expect(doc.child(1).child(1).child(0).attrs.colwidth).toEqual([120]);
    expect(saveMarkdown(doc, ctx)).toBe(md);
  });

  it("speichert geänderte Breiten", () => {
    const { doc, ctx } = loadMarkdown("| a | b |\n| - | - |\n| 1 | 2 |\n", schema);
    const json = doc.toJSON();
    for (const row of json.content[0].content) row.content[1].attrs.colwidth = [200];
    const saved = saveMarkdown(schema.nodeFromJSON(json), ctx);
    expect(saved).toBe("<!-- spalten: 0,200 -->\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    expect(loadMarkdown(saved, schema).doc.child(0).child(0).child(1).attrs.colwidth).toEqual([200]);
  });
});

describe("Leere Aufgaben", () => {
  const schema = getSchema(baseExtensions());

  it("zeigt „- [ ]“ als Ankreuzfeld und lässt die Datei unverändert", () => {
    const md = "## Zu erledigen\n\n- [ ] \n";
    const { doc, ctx } = loadMarkdown(md, schema);
    expect(doc.child(1).type.name).toBe("taskList");
    expect(saveMarkdown(doc, ctx)).toBe(md);
  });

  it("behält das Kästchen beim erneuten Speichern", () => {
    const { doc } = loadMarkdown("- [x] a\n- [ ]\n", schema);
    expect(serializeBlock(doc.child(0))).toBe("- [x] a\n- [ ]");
  });
});

describe("leere Listenpunkte", () => {
  it("bleiben bearbeitbar und unverändert", () => {
    for (const md of ["- \n", "1. \n", "- a\n- \n"]) {
      const { doc, ctx } = load(md);
      expect(doc.child(0).type.name).not.toBe("rawBlock");
      expect(saveMarkdown(doc, ctx)).toBe(md);
    }
  });
});
