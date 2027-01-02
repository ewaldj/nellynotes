import { getSchema } from "@tiptap/core";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { DEFAULT_PDF, breakable, pageGeometry, toPdfDefinition } from "../src/export/pdfdoc";
import { loadMarkdown } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const require = createRequire(import.meta.url);
const schema = getSchema(baseExtensions());
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmjHgAAAABJRU5ErkJggg==";

async function build(md: string) {
  const doc = loadMarkdown(md, schema).doc;
  const pictures = new Map([["a.png", { data: PNG, width: 3000, height: 9000 }]]);
  const pdfMake = require("pdfmake/build/pdfmake");
  const fs = require("node:fs");
  const dir = require.resolve("dejavu-fonts-ttf/package.json").replace("package.json", "ttf/");
  const vfs: Record<string, string> = {};
  for (const f of ["DejaVuSans.ttf", "DejaVuSansMono.ttf"]) vfs[f] = fs.readFileSync(dir + f).toString("base64");
  pdfMake.addVirtualFileSystem(vfs);
  const face = (f: string) => ({ normal: f, bold: f, italics: f, bolditalics: f });
  pdfMake.addFonts({ Sans: face("DejaVuSans.ttf"), Mono: face("DejaVuSansMono.ttf") });
  const bytes: Uint8Array = await pdfMake.createPdf(toPdfDefinition(doc, "T", pictures, DEFAULT_PDF)).getBuffer();
  return Buffer.from(bytes).toString("latin1");
}

describe("PDF", () => {
  it("enthält Links, Bilder und bricht lange Inhalte auf mehrere Seiten um", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => `| ${i} | ${"x".repeat(200)} |`).join("\n");
    const code = Array.from({ length: 150 }, (_, i) => `const sehrLang${i} = "${"y".repeat(150)}";`).join("\n");
    const pdf = await build(
      `# Titel 📌\n\n[Web](https://example.org/seite) **fett** \`code\` ![b](a.png)\n\n- [x] ja\n- [ ] nein\n\n> Zitat\n\n| n | lang |\n| - | - |\n${rows}\n\n\`\`\`js\n${code}\n\`\`\`\n\n<!-- pagebreak -->\n\n<!-- Kommentar -->\n\nEnde\n`,
    );
    expect(pdf.startsWith("%PDF")).toBe(true);
    expect(pdf).toContain("https://example.org/seite");
    expect(pdf).toContain("/Image");
    expect(pdf.match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(8);
  }, 30000);

  it("setzt schmale Tabellen nebeneinander und färbt Zeilen ein", () => {
    const t = "| a | b |\n| - | - |\n| 1 | 2 |";
    const md = `<!-- breite: 50% -->\n${t}\n\n<!-- breite: 50%; zeilen: 2 -->\n${t}\n\n<!-- breite: 66% -->\n${t}\n\n${t}\n`;
    const { content } = toPdfDefinition(loadMarkdown(md, schema).doc, "T", new Map(), DEFAULT_PDF);
    expect(content.map((c: any) => c.columns?.length ?? "ganz")).toEqual([2, 1, "ganz"]);
    const [first, second] = content[0].columns;
    expect(first.width + second.width).toBeLessThan(pageGeometry(DEFAULT_PDF).width);
    expect(second.stack[0].layout.fillColor(1)).toBe("#f0f1f4");
    expect(first.stack[0].layout.fillColor(1)).toBeNull();
  });

  it("setzt Umbruchstellen in überlange Wörter", () => {
    expect(breakable("a".repeat(60))).toContain("\u200B");
    expect(breakable("kurzes Wort")).toBe("kurzes Wort");
  });
});
