// Befehle für die Gestaltung von Text und Absätzen.
import { locale, t } from "../i18n";
import type { Editor } from "@tiptap/core";
import type { MenuItem, Swatch } from "../ui/dom";
import { toast } from "../ui/dom";

/** Als rgb() gespeichert, damit nie ein "#" in der Notiz landet. */
export const TEXT_COLORS: [string, string][] = [
  [t("Rot"), "rgb(217,48,37)"], [t("Orange"), "rgb(227,116,0)"], [t("Grün"), "rgb(24,128,56)"],
  [t("Blau"), "rgb(26,115,232)"], [t("Violett"), "rgb(147,52,230)"], [t("Grau"), "rgb(128,134,139)"],
];
export const MARKER_COLORS: [string, string][] = [
  [t("Gelb"), "rgb(255,232,100)"], [t("Grün"), "rgb(180,240,160)"], [t("Blau"), "rgb(170,215,255)"],
  [t("Rosa"), "rgb(255,190,215)"], [t("Orange"), "rgb(255,205,140)"],
];

/** hsl → "rgb(r,g,b)" */
function rgb(hue: number, saturation: number, light: number) {
  const a = saturation * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return `rgb(${channel(0)},${channel(8)},${channel(4)})`;
}

const HUES = [195, 218, 250, 272, 292, 340, 5, 22, 38, 52, 68, 100];
const GRAYS = HUES.map((_, i) => rgb(0, 0, 1 - i / (HUES.length - 1)));
const shades = (steps: number[]) => steps.map((light) => HUES.map((hue) => rgb(hue, 0.8, light)));
export const TEXT_PALETTE = [GRAYS, ...shades([0.18, 0.26, 0.34, 0.42, 0.5, 0.6, 0.7, 0.8])];
/** Marker nur in hellen Tönen, damit der Text darauf lesbar bleibt. */
export const MARKER_PALETTE = shades([0.6, 0.68, 0.75, 0.82, 0.9]);

/** Der Farbwähler des Systems liefert "#rrggbb"; in der Notiz steht rgb(). */
const asRgb = (color: string) =>
  color.startsWith("#") ? `rgb(${[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(",")})` : color;

/** Ändert eine Angabe am markierten Text und behält die übrigen (Farbe, Größe, Schrift). */
export function setStyle(editor: Editor, key: "color" | "fontSize" | "fontFamily", value: string | null) {
  const current = editor.getAttributes("textStyle");
  const next: Record<string, string | null> = { color: current.color ?? null, fontSize: current.fontSize ?? null, fontFamily: current.fontFamily ?? null, [key]: value };
  const chain = editor.chain().focus();
  if (Object.values(next).some(Boolean)) chain.setMark("textStyle", next).run();
  else chain.unsetMark("textStyle").run();
}

export const colorSwatches = (editor: Editor): Swatch[] =>
  TEXT_COLORS.map(([title, color]) => ({ title, color, active: editor.isActive("textStyle", { color }), run: () => setStyle(editor, "color", color) }));

export const markerSwatches = (editor: Editor): Swatch[] =>
  MARKER_COLORS.map(([title, color]) => ({ title, color, active: editor.isActive("highlight", { color }), run: () => editor.chain().focus().setMark("highlight", { color }).run() }));

export const colorMenu = (editor: Editor): MenuItem[] => [
  { label: t("Textfarbe"), caption: true },
  { label: t("Textfarbe"), swatches: colorSwatches(editor) },
  { label: t("Weitere Farben …"), palette: { rows: TEXT_PALETTE, pick: (color) => setStyle(editor, "color", asRgb(color)) } },
  { label: t("Standardfarbe"), run: () => setStyle(editor, "color", null) },
];

export const markerMenu = (editor: Editor): MenuItem[] => [
  { label: t("Textmarker"), caption: true },
  { label: t("Textmarker"), swatches: markerSwatches(editor) },
  { label: t("Weitere Farben …"), palette: { rows: MARKER_PALETTE, pick: (color) => editor.chain().focus().setMark("highlight", { color: asRgb(color) }).run() } },
  { label: t("Markierung entfernen"), run: () => editor.chain().focus().unsetMark("highlight").run() },
];

export function fontMenu(editor: Editor): MenuItem[] {
  // Jeder Eintrag ist in seiner eigenen Schrift geschrieben.
  const family = (label: string, value: string | null): MenuItem => ({ label, style: value ? `font-family:${value}` : "", run: () => setStyle(editor, "fontFamily", value) });
  const size = (label: string, value: string | null): MenuItem => ({ label, run: () => setStyle(editor, "fontSize", value) });
  return [
    { label: t("Schriftart"), caption: true },
    family(t("Wie die Notiz"), null),
    family(t("Schlicht (Arial)"), "Helvetica, Arial, sans-serif"),
    family(t("Klassisch (Georgia)"), "Georgia, serif"),
    family(t("Schreibmaschine (Menlo)"), "Menlo, Consolas, monospace"),
    { label: t("Schriftgröße"), caption: true },
    size(t("Klein"), "0.85em"), size(t("Normal"), null), size(t("Groß"), "1.25em"), size(t("Sehr groß"), "1.6em"),
  ];
}

export function clearFormat(editor: Editor) {
  const chain = editor.chain().focus();
  // Links und Verweise sind Inhalt und bleiben.
  for (const mark of ["bold", "italic", "strike", "underline", "code", "textStyle", "highlight", "superscript", "subscript"]) chain.unsetMark(mark);
  chain.updateAttributes("paragraph", { align: null, indent: 0 }).updateAttributes("heading", { align: null, indent: 0 }).run();
}

/** Ausrichtung und Einzug lassen sich nur an Absätzen speichern, die für sich stehen. */
function topBlocks(editor: Editor, change: (attrs: Record<string, any>) => Record<string, any>) {
  const { from, to } = editor.state.selection;
  const tr = editor.state.tr;
  let found = false;
  editor.state.doc.forEach((node, pos) => {
    if (pos + node.nodeSize <= from || pos > to || (node.type.name !== "paragraph" && node.type.name !== "heading")) return;
    found = true;
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...change(node.attrs) });
  });
  if (found) editor.view.dispatch(tr);
  editor.commands.focus();
  return found;
}

export function setAlign(editor: Editor, align: string | null) {
  if (editor.isActive("table")) return toast(t("In Tabellen richtest du ganze Spalten aus: Symbole in der Tabellenzeile."));
  if (!topBlocks(editor, () => ({ align }))) toast(t("Ausrichten lassen sich Absätze und Überschriften."));
}

export function indent(editor: Editor, direction: 1 | -1) {
  for (const item of ["listItem", "taskItem"]) {
    if (!editor.isActive(item)) continue;
    if (direction > 0) editor.chain().focus().sinkListItem(item).run();
    else editor.chain().focus().liftListItem(item).run();
    return;
  }
  if (!topBlocks(editor, (a) => ({ indent: Math.max(0, Math.min(8, a.indent + direction)) }))) toast(t("Einrücken lassen sich Absätze, Überschriften und Listenpunkte."));
}

export function insertDate(editor: Editor, withTime: boolean) {
  const now = new Date();
  const date = now.toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" });
  const time = now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  editor.chain().focus().insertContent(withTime ? `${date} ${time}` : date).run();
}
