// Symbole des Ordnerbaums, angelehnt an den Finder.
const svg = (cls: string, path: string) => {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("viewBox", "0 0 16 16");
  el.setAttribute("class", cls);
  el.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", path);
  el.append(p);
  return el;
};

export const chevron = (open: boolean) => svg(open ? "chevron open" : "chevron", "M6 3.5 10.5 8 6 12.5");

/** Ordner als Umriss wie in Apple Notizen; grau, außer er hat eine eigene Farbe. */
export function folderIcon(color?: { name: string; value: string }) {
  const el = svg("folder-icon", "M1.5 12V4.2c0-.8.6-1.4 1.4-1.4h2.9c.4 0 .8.2 1.1.5l.9 1h5.3c.8 0 1.4.6 1.4 1.4V12c0 .8-.6 1.4-1.4 1.4H2.9c-.8 0-1.4-.6-1.4-1.4ZM1.5 6.4h13");
  if (color) {
    el.style.color = color.value;
    el.setAttribute("data-color", color.name);
  }
  return el;
}

/** Offenes oder durchgestrichenes Auge für Passwortfelder. */
export const eyeIcon = (crossed: boolean) =>
  svg("eye-icon", "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8ZM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" + (crossed ? "M2.5 13.5 13.5 2.5" : ""));

/** Blatt mit Stift: „Neue Notiz“. */
export const composeIcon = () =>
  svg("compose-icon", "M7.5 3H4c-1.1 0-2 .9-2 2v7c0 1.1.9 2 2 2h7c1.1 0 2-.9 2-2V8.500M12.4 2.2a1.270 1.270 0 0 1 1.800 1.800L8.500 9.700l-2.400.6.6-2.400Z");
