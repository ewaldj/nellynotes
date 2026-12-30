import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EN } from "../src/i18n/en";

const sources = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.startsWith("i18n"));
const keys = sources.flatMap((f) =>
  [...readFileSync(`src/${f}`, "utf8").matchAll(/(?<![\w$.])t\(("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]) as string));
const slots = (s: string) => [...new Set(s.match(/\{\d\}/g))].sort().join();

describe("Sprachen", () => {
  it("hat für jeden Text eine englische Fassung", () => {
    expect(keys.length).toBeGreaterThan(300);
    expect(keys.filter((k) => EN[k] === undefined)).toEqual([]);
  });

  it("verwendet in beiden Fassungen dieselben Platzhalter", () => {
    expect(Object.entries(EN).filter(([de, en]) => en && slots(de) !== slots(en)).map(([de]) => de)).toEqual([]);
  });
});
