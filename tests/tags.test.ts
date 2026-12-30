import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { addTag, removeTag, tagName } from "../src/core/tags";
import { serializeBlock } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

describe("Tags", () => {
  it("prüft Namen", () => {
    expect(tagName(" #Cisco ACL ")).toBe("Cisco-ACL");
    expect(tagName("123")).toBeNull();
    expect(tagName("büro!")).toBe("büro");
  });

  it("hängt Tags am Ende an und sammelt sie in einer Zeile", () => {
    const one = addTag("# Titel\n\nText\n", "cisco");
    expect(one).toBe("# Titel\n\nText\n\n#cisco\n");
    expect(addTag(one, "acl")).toBe("# Titel\n\nText\n\n#cisco #acl\n");
    expect(addTag("", "x")).toBe("#x\n");
    expect(addTag("a\r\n", "x")).toBe("a\r\n\r\n#x\r\n");
  });

  it("stellt den Tag nicht in einen offenen Codeblock", () => {
    expect(addTag("```\ncode\n", "x")).toBe("#x\n\n```\ncode\n");
  });

  it("entfernt Tags wieder spurlos", () => {
    expect(removeTag("# T\n\nText\n\n#cisco\n", "cisco")).toBe("# T\n\nText\n");
    expect(removeTag("Text\n\n#cisco #acl\n", "Cisco")).toBe("Text\n\n#acl\n");
  });

  it("lässt im Satz das Wort stehen und Code in Ruhe", () => {
    const md = "Das ist #idee. Nicht #ideen und `#idee`.\n```\n#idee\n```\n";
    expect(removeTag(md, "idee")).toBe("Das ist idee. Nicht #ideen und `#idee`.\n```\n#idee\n```\n");
  });

  it("entfernt Tags aus dem Frontmatter", () => {
    expect(removeTag("---\ntags: [Arbeit, büro]\n---\nx\n", "büro")).toBe("---\ntags: [Arbeit]\n---\nx\n");
    expect(removeTag("---\ntags:\n  - a\n  - b\n---\nx\n", "a")).toBe("---\ntags:\n  - b\n---\nx\n");
  });

  it("bleibt beim Speichern aus dem Editor ein Tag", () => {
    const schema = getSchema(baseExtensions());
    expect(serializeBlock(schema.nodes.paragraph.create(null, schema.text("#cisco #acl")))).toBe("#cisco #acl");
  });
});
