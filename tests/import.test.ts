// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toMarkdown } from "../src/import/convert";
import { md5 } from "../src/import/md5";
import { oneNoteNotes, readSource, type Resource } from "../src/import/sources";
import { loadMarkdown } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const schema = getSchema(baseExtensions());
const bytes = (s: string) => new TextEncoder().encode(s);
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmjHgAAAABJRU5ErkJggg==";

async function run(file: string, data: Uint8Array, siblings: Record<string, string> = {}) {
  const notes = await readSource(file, data, async (p) => (siblings[p] ? bytes(siblings[p]) : null));
  const saved: Resource[] = [];
  const out = [];
  for (const note of notes) {
    const md = await toMarkdown(note, schema, async (r) => (saved.push(r), `attachments/N/${r.name}`));
    out.push({ title: note.title, md });
  }
  return { notes: out, saved, md: out[0].md };
}

const rawBlocks = (md: string) => loadMarkdown(md, schema).doc.toJSON().content.filter((n: any) => n.type === "rawBlock");

describe("HTML-Import", () => {
  const html = `<!DOCTYPE html><html><head><title>Meine Seite</title><style>p{color:red}</style></head><body>
    <h1>Überschrift</h1><p>Text <b>fett</b> <a href="https://example.org">Link</a> <a href="javascript:alert(1)">böse</a></p>
    <script>alert("x")</script><img src="seite_files/a%20b.png" width="120" style="float:right" onerror="alert(1)">
    <ul><li>eins</li><li>zwei<ul><li>drei</li></ul></li></ul>
    <table><tr><th>A</th><th>B</th></tr><tr><td><ul><li>x</li><li>y</li></ul></td><td><p>z1</p><p>z2</p></td></tr><tr><td colspan="2">breit</td></tr></table>
    <table><tr><td><h2>Layout</h2></td></tr></table><pre><code class="language-js">const a = 1;</code></pre></body></html>`;

  it("übernimmt Inhalt, Bilder und Original ohne Skripte", async () => {
    const { md, saved, notes } = await run("seite.html", bytes(html), { "seite_files/a b.png": "PNG" });
    expect(notes[0].title).toBe("Meine Seite");
    expect(md).toContain("# Überschrift");
    expect(md).toContain("**fett**");
    expect(md).toContain("[Link](https://example.org)");
    expect(md).toContain('<img src="attachments/N/a%20b.png" width="120" align="right">');
    expect(md).toMatch(/\| • x<br>• y\s*\| z1<br>z2\s*\|/);
    expect(md).toContain("breit");
    expect(md).toContain("## Layout");
    expect(md).toContain("```js\nconst a = 1;\n```");
    expect(md).toContain("Original: [seite.html](attachments/N/seite.html)");
    expect(md).not.toMatch(/alert|javascript:|color:red|onerror/);
    expect(saved.map((r) => r.name)).toEqual(["a b.png", "seite.html"]);
    expect(rawBlocks(md)).toEqual([]);
  });

  it("liest Windows-1252", async () => {
    const data = new Uint8Array([...bytes('<meta charset="windows-1252"><p>Gr'), 0xfc, 0xdf, 0x65, ...bytes("</p>")]);
    expect((await run("a.htm", data)).md).toContain("Grüße");
  });
});

describe("OneNote (MHTML)", () => {
  it("löst eingebettete Bilder auf", async () => {
    const mht = [
      "MIME-Version: 1.0",
      'Content-Type: multipart/related; boundary="----x"',
      "",
      "------x",
      "Content-Location: file:///C:/ABC/seite.htm",
      "Content-Transfer-Encoding: quoted-printable",
      'Content-Type: text/html; charset="utf-8"',
      "",
      '<html><head><title>OneNote Seite</title></head><body><p>Gr=C3=BC=C3=9Fe aus =',
      'OneNote</p><img src=3D"seite-Dateien/image001.png"></body></html>',
      "------x",
      "Content-Location: file:///C:/ABC/seite-Dateien/image001.png",
      "Content-Transfer-Encoding: base64",
      "Content-Type: image/png",
      "",
      PNG,
      "------x--",
      "",
    ].join("\r\n");
    const { md, saved, notes } = await run("x.mht", bytes(mht));
    expect(notes[0].title).toBe("OneNote Seite");
    expect(md).toContain("Grüße aus OneNote");
    expect(md).toContain("![](attachments/N/image001.png)");
    expect(saved[0].bytes.length).toBeGreaterThan(60);
  });


});

describe("Evernote (ENEX)", () => {
  it("MD5 stimmt mit der Referenz überein", () => {
    for (const s of ["", "abc", "x".repeat(200)]) expect(md5(bytes(s))).toBe(createHash("md5").update(s).digest("hex"));
  });

  it("übernimmt Notizen mit Tags, Aufgaben, Bildern und Anhängen", async () => {
    const image = Buffer.from(PNG, "base64");
    const hash = createHash("md5").update(image).digest("hex");
    const enex = `<?xml version="1.0" encoding="UTF-8"?><en-export>
<note><title>Einkauf &amp; Plan</title><created>20240131T120000Z</created><tag>Haus halt</tag><tag>büro</tag>
<content><![CDATA[<?xml version="1.0"?><!DOCTYPE en-note SYSTEM "x"><en-note><div>Vorher</div><div><en-todo checked="true"/>Milch</div><div><en-todo/>Brot</div><div><en-media type="image/png" hash="${hash}"/></div><div>Nachher</div></en-note>]]></content>
<resource><data encoding="base64">${PNG}</data><mime>image/png</mime><resource-attributes><file-name>foto.png</file-name></resource-attributes></resource>
<resource><data encoding="base64">${Buffer.from("pdf").toString("base64")}</data><mime>application/pdf</mime></resource>
</note><note><title>Zwei</title><content><![CDATA[<en-note><ul style="--en-todo:true"><li style="--en-checked:false"><div>neu</div></li></ul></en-note>]]></content></note></en-export>`;
    const { notes } = await run("export.enex", bytes(enex));
    expect(notes.map((n) => n.title)).toEqual(["Einkauf & Plan", "Zwei"]);
    const md = notes[0].md;
    expect(md).toContain('tags: ["Haus halt", "büro"]');
    expect(md).toContain('erstellt: "2024-01-31 12:00"');
    expect(md).toContain("- [x] Milch\n- [ ] Brot");
    expect(md).toContain("![](attachments/N/foto.png)");
    expect(md).toContain("[Attachment 2.pdf](attachments/N/Attachment%202.pdf)");
    expect(md.indexOf("Vorher")).toBeLessThan(md.indexOf("Milch"));
    expect(md.indexOf("foto.png")).toBeLessThan(md.indexOf("Nachher"));
    expect(notes[1].md).toContain("- [ ] neu");
  });
});

describe("OneNote (.one)", () => {
  it("macht aus jeder Seite eine Notiz mit Aufgaben, Code und Bildern", async () => {
    const [note] = oneNoteNotes([{
      title: "Switch", section: "Netz", created: "2024-01-31 12:00", ink: true,
      html: '<p>Text <strong>fett</strong></p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>erledigt</p></li></ul><pre><code>interface Gi1\n shutdown</code></pre><p><img src="en:one0"></p>',
      files: [{ id: "one0", name: "bild.png", data: PNG }],
    }]);
    const md = await toMarkdown(note, schema, async (r) => `attachments/N/${r.name}`);
    expect(md).toContain("**fett**");
    expect(md).toContain("- [x] erledigt");
    expect(md).toContain("```\ninterface Gi1\n shutdown\n```");
    expect(md).toContain("attachments/N/bild.png");
    expect(md).toContain("Handwriting");
    expect(note.section).toBe("Netz");
  });

  it("meldet eine leere Datei", () => expect(() => oneNoteNotes([])).toThrow(/No pages/));
});
