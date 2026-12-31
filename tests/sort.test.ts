import { describe, expect, it } from "vitest";
import { reorder, sortNotes } from "../src/core/sort";

const note = (path: string, modified: number) => ({ path, title: path, modified });
const notes = [note("b", 1), note("a", 2), note("c10", 3), note("c2", 4)];
const paths = (l: { path: string }[]) => l.map((n) => n.path);

describe("Sortierung je Ordner", () => {
  it("sortiert nach Name in beide Richtungen, Zahlen natürlich", () => {
    expect(paths(sortNotes(notes, "asc", [], [], "de"))).toEqual(["a", "b", "c2", "c10"]);
    expect(paths(sortNotes(notes, "desc", [], [], "de"))).toEqual(["c10", "c2", "b", "a"]);
  });
  it("zeigt zuletzt geöffnete zuerst, nie geöffnete nach Datum darunter", () => {
    expect(paths(sortNotes(notes, "used", [], [], "de", ["a", "b"]))).toEqual(["a", "b", "c2", "c10"]);
  });
  it("hält Favoriten oben, außer in eigener Reihenfolge", () => {
    expect(paths(sortNotes(notes, "asc", [], ["c10"], "de"))).toEqual(["c10", "a", "b", "c2"]);
    expect(paths(sortNotes(notes, "manual", ["b", "c10", "a", "c2"], ["c10"], "de"))).toEqual(["b", "c10", "a", "c2"]);
  });
  it("stellt neue Notizen in eigener Reihenfolge nach oben", () => {
    expect(paths(sortNotes(notes, "manual", ["b", "a"], [], "de"))).toEqual(["c2", "c10", "b", "a"]);
  });
  it("verschiebt gezogene Einträge vor oder hinter das Ziel", () => {
    expect(reorder(["a", "b", "c", "d"], ["d"], "b", false)).toEqual(["a", "d", "b", "c"]);
    expect(reorder(["a", "b", "c", "d"], ["a", "b"], "c", true)).toEqual(["c", "a", "b", "d"]);
    expect(reorder(["a", "b"], ["a"], "a", true)).toEqual(["a", "b"]);
  });
});
