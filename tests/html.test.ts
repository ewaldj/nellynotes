// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { toHtml } from "../src/export/html";
import { loadMarkdown } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

const schema = getSchema(baseExtensions());

describe("HTML export", () => {
  it("embeds attached files and leaves web and note links alone", async () => {
    const md = "[a b.py](attachments/n/a%20b.py) [web](https://example.com) [note](Other.md) [bad](javascript:alert(1))\n";
    const html = await toHtml(loadMarkdown(md, schema).doc, "n", async () => "data:text/plain;base64,eA==");
    expect(html).toContain('href="data:text/plain;base64,eA==" download="a b.py"');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('href="Other.md"');
    expect(html).not.toContain("javascript:");
  });
});
