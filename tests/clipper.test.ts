// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toMarkdown } from "../src/import/convert";
import { readClip } from "../src/import/sources";
import { baseExtensions } from "../src/markdown/schema";

const sent: string[] = [];
(window as any).browser = {
  i18n: { getMessage: (key: string) => key },
  runtime: { sendMessage: async (m: { html: string }) => void sent.push(m.html), onMessage: { addListener: () => {} } },
};
new Function(readFileSync("clipper/firefox/clip.js", "utf8"))();
const clip = (mode: string) => (window as any).nellyClip(mode) as Promise<string>;

const markdown = async (html: string) => {
  const note = await readClip(new TextEncoder().encode("<!doctype html>\n" + html));
  return { title: note!.title, text: await toMarkdown(note!, getSchema(baseExtensions()), async () => "") };
};

document.title = "Preise";
document.body.innerHTML = `<nav>Menü</nav><main><p>Anfang <b>fett</b></p><p style="display:none">geheim</p>
  <table><tr><th>Modul<span style="display:block">(pro Stück)</span></th><th>Preis</th></tr><tr><td id="a">32 GB</td><td>165 €</td></tr></table></main>`;

describe("Web-Clipper", () => {
  it("übernimmt die Seite ohne Unsichtbares, mit Tabelle und Quelle", async () => {
    expect(await clip("page")).toBe("saved");
    const { title, text } = await markdown(sent.pop()!);
    expect(title).toBe("Preise");
    expect(text).toContain('quelle: "http://localhost');
    expect(text).toContain("Anfang **fett**");
    expect(text).toContain("Modul<br>(pro Stück)");
    expect(text).not.toMatch(/geheim|Menü|Original:/);
  });

  it("übernimmt nur die Markierung", async () => {
    const cell = document.getElementById("a")!.firstChild!;
    getSelection()!.setBaseAndExtent(cell, 0, cell, 2);
    expect(await clip("selection")).toBe("saved");
    expect((await markdown(sent.pop()!)).text).toContain("32");
    getSelection()!.removeAllRanges();
    expect(await clip("selection")).toBe("nothing");
  });

  it("übernimmt nur den angeklickten Bereich", async () => {
    await clip("pick");
    const table = document.querySelector("table")!;
    table.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    table.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const { text } = await markdown(sent.pop()!);
    expect(text).toContain("165 €");
    expect(text).not.toContain("Anfang");
    expect(document.getElementById("nelly-clip-hint")).toBeNull();
  });

  it("wartet auf eine noch nicht fertig geschriebene Datei", async () => {
    expect(await readClip(new TextEncoder().encode("<!doctype html>\n<html><body>halb"))).toBeNull();
  });
});
