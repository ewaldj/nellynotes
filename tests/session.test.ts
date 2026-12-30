import { beforeEach, describe, expect, it } from "vitest";
import type { Api } from "../src/core/api";
import { rewriteLinks, resolveLink, encodeLink } from "../src/core/paths";
import { NoteSession } from "../src/ui/note";

let files: Map<string, string>;
const api = {
  read: async (p: string) => {
    if (!files.has(p)) throw new Error("fehlt");
    return { content: files.get(p)!, hash: files.get(p)! };
  },
  save: async (p: string, c: string, base: string | null) => {
    const old = files.get(p);
    if (old === undefined && base) return { status: "conflict", content: null, hash: null };
    if (old !== undefined && old !== c && base !== old) return { status: "conflict", content: old, hash: old };
    files.set(p, c);
    return { status: "saved", hash: c };
  },
  create: async (_: string, title: string, c: string) => (files.set(`${title}.md`, c), `${title}.md`),
  snapshot: async () => {},
} as unknown as Api;

let text = "";
let conflict = false;
let session: NoteSession;
const type = (t: string) => ((text = t), session.changed());

beforeEach(async () => {
  files = new Map([["a.md", "alt"], ["b.md", "b"]]);
  session = new NoteSession(() => api, { markdown: () => text, show: (c) => (text = c), status: () => {}, conflict: (s) => (conflict = !!s) });
  await session.open("a.md");
});

describe("Speichern und externe Änderungen", () => {
  it("speichert beim Notizwechsel", async () => {
    type("neu");
    await session.open("b.md");
    expect(files.get("a.md")).toBe("neu");
  });

  it("lädt externe Änderungen, wenn nichts offen ist", async () => {
    files.set("a.md", "extern");
    await session.externalChange();
    expect(text).toBe("extern");
    expect(conflict).toBe(false);
  });

  it("überschreibt bei Konflikt nichts", async () => {
    type("meins");
    files.set("a.md", "extern");
    await session.save();
    expect(conflict).toBe(true);
    expect(files.get("a.md")).toBe("extern");
  });

  it("legt beim Verlassen eines Konflikts eine Kopie an", async () => {
    type("meins");
    files.set("a.md", "extern");
    await session.open("b.md");
    expect(files.get("a.md")).toBe("extern");
    expect(files.get("a (Konflikt).md")).toBe("meins");
  });

  it.each([
    ["mine", "meins", undefined],
    ["theirs", "extern", undefined],
    ["both", "extern", "meins"],
  ] as const)("löst den Konflikt: %s", async (choice, inFile, copy) => {
    type("meins");
    files.set("a.md", "extern");
    await session.externalChange();
    await session.resolve(choice);
    expect(files.get("a.md")).toBe(inFile);
    expect(files.get("a (meine Fassung).md")).toBe(copy);
    expect(session.inConflict).toBe(false);
  });

  it("verliert beim Umbenennen keine gleichzeitige Eingabe", async () => {
    const moving = session.move(async (from) => {
      type("während");
      files.set("c.md", files.get(from)!);
      files.delete(from);
      return "c.md";
    });
    await Promise.all([moving, session.save()]);
    expect(files.get("c.md")).toBe("während");
    expect(files.has("a.md")).toBe(false);
    expect(conflict).toBe(false);
  });

  it("behandelt externes Löschen während der Eingabe als Konflikt", async () => {
    type("meins");
    files.delete("a.md");
    await session.externalChange();
    expect(conflict).toBe(true);
    await session.resolve("mine");
    expect(files.get("a.md")).toBe("meins");
  });
});

describe("Links", () => {
  it("passt Anhang-Links beim Verschieben an", () => {
    const md = "![a](attachments/N/b%20c.png)\n[d](<attachments/N/ü x.pdf>)\n<img src=\"attachments/N/e.png\">\n[w](https://x.at)\n```\n[x](attachments/N/y)\n```";
    expect(rewriteLinks(md, "", "Archiv")).toBe(
      "![a](../attachments/N/b%20c.png)\n[d](../attachments/N/ü%20x.pdf)\n<img src=\"../attachments/N/e.png\">\n[w](https://x.at)\n```\n[x](attachments/N/y)\n```",
    );
    expect(rewriteLinks("[a](../attachments/N/b.png)", "Archiv", "")).toBe("[a](attachments/N/b.png)");
  });

  it("passt Links beim Verschieben ganzer Ordner an", () => {
    const moved = (p: string) => (p.startsWith("A/") ? "X/A/" + p.slice(2) : p);
    const inside = "![i](attachments/N/b.png) [n](Nachbar.md) [raus](../Oben.md) [web](https://x.at)";
    expect(rewriteLinks(inside, "A", "X/A", moved)).toBe("![i](attachments/N/b.png) [n](Nachbar.md) [raus](../../Oben.md) [web](https://x.at)");
    expect(rewriteLinks("[rein](A/Ziel.md) [fremd](<B/c d.md>)", "", "", moved)).toBe("[rein](X/A/Ziel.md) [fremd](<B/c d.md>)");
  });

  it("kodiert und löst Pfade auf", () => {
    expect(encodeLink("attachments/Plan (neu)/Ä #1.pdf")).toBe("attachments/Plan%20%28neu%29/Ä%20%231.pdf");
    expect(resolveLink("A/B", "../c%20d.md#x")).toBe("A/c d.md");
    expect(resolveLink("", "../x")).toBeNull();
  });
});
