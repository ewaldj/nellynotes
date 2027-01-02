// @vitest-environment jsdom
import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { blockOffsets, mapScroll } from "../src/editor/splitsync";
import { loadMarkdown } from "../src/markdown/convert";
import { baseExtensions } from "../src/markdown/schema";

describe("Geteilte Ansicht", () => {
  it("findet den Anfang jedes Blocks im Quelltext", () => {
    const text = "---\ntags: a\n---\n\n# Titel\n\n<!-- breite: 50% -->\n| a |\n| - |\n\nEnde\n";
    const { ctx } = loadMarkdown(text, getSchema(baseExtensions()));
    expect(blockOffsets(ctx).map((o) => text.slice(o, o + 4))).toEqual(["# Ti", "<!--", "Ende"]);
  });

  it("verteilt zwischen den Stützpunkten und trifft Anfang und Ende", () => {
    const anchors: [number, number][] = [[100, 300], [200, 300], [400, 500]];
    expect(mapScroll(anchors, [1000, 800], 0)).toBe(0);
    expect(mapScroll(anchors, [1000, 800], 50)).toBe(150);
    expect(mapScroll(anchors, [1000, 800], 250)).toBe(400);
    expect(mapScroll(anchors, [1000, 800], 1000)).toBe(800);
  });
});
