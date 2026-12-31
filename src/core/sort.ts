// Reihenfolge der Notizen innerhalb eines Ordners.

export type SortMode = "date" | "asc" | "desc" | "used" | "manual";

interface Sortable { path: string; title: string; modified: number }

/**
 * "manual" folgt der gespeicherten Liste; was dort noch fehlt (neue Notizen), steht oben.
 * In den anderen Arten kommen Favoriten zuerst. "used" folgt den zuletzt geöffneten; nie geöffnete stehen nach Datum darunter.
 */
export function sortNotes<T extends Sortable>(notes: T[], mode: SortMode, order: string[], favorites: string[], locale: string, recent: string[] = []): T[] {
  const byDate = (a: T, b: T) => b.modified - a.modified;
  if (mode === "manual") {
    const place = new Map(order.map((path, i) => [path, i]));
    return [...notes].sort((a, b) => (place.get(a.path) ?? -1) - (place.get(b.path) ?? -1) || byDate(a, b));
  }
  const byName = (a: T, b: T) => a.title.localeCompare(b.title, locale, { numeric: true });
  const opened = new Map(recent.map((path, i) => [path, i]));
  const byUse = (a: T, b: T) => (opened.get(a.path) ?? recent.length) - (opened.get(b.path) ?? recent.length) || byDate(a, b);
  const compare = mode === "used" ? byUse : mode === "asc" ? byName : mode === "desc" ? (a: T, b: T) => byName(b, a) : byDate;
  const pinned = (n: T) => Number(favorites.includes(n.path));
  return [...notes].sort((a, b) => pinned(b) - pinned(a) || compare(a, b));
}

/** Setzt die gezogenen Pfade vor oder hinter das Ziel. */
export function reorder(paths: string[], dragged: string[], target: string, after: boolean): string[] {
  if (dragged.includes(target)) return paths;
  const moving = paths.filter((p) => dragged.includes(p));
  const rest = paths.filter((p) => !dragged.includes(p));
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, ...moving);
  return rest;
}
