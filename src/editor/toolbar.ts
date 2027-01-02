// Formatierungsleiste; die Tabellenzeile erscheint nur innerhalb einer Tabelle.
import { t } from "../i18n";
import { paragraphBesideTable } from "./editor";
import { SHARES, setShare, shadeRows, shareOf } from "./tablemenu";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { TableMap, moveTableColumn, moveTableRow, selectedRect } from "@tiptap/pm/tables";
import { ask, h, keyLabel, menuBelow, toast } from "../ui/dom";
import { toggleCodeBlock } from "./codeblock";
import { clearFormat, colorMenu, fontMenu, indent, insertDate, markerMenu, setAlign } from "./format";

/** Vier Textzeilen, je nach Ausrichtung versetzt. */
function alignIcon(align: "left" | "center" | "right" | "justify") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  const x = (width: number) => (align === "left" || align === "justify" ? 2 : align === "right" ? 14 - width : 8 - width / 2);
  path.setAttribute("d", (align === "justify" ? [12, 12, 12, 12] : [12, 7, 12, 7]).map((width, i) => `M${x(width)} ${3 + i * 3.3}h${width}`).join(""));
  svg.append(path);
  return svg;
}

/** Drehpfeil nach links oder rechts. */
export function rotateIcon(direction: "left" | "right") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon rotate");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", direction === "left" ? "M3 8.5a5 5 0 1 0 1.6-3.7M4.3 1.6v3.5h3.5" : "M13 8.5a5 5 0 1 1-1.6-3.7M11.7 1.6v3.5H8.2");
  svg.append(path);
  return svg;
}

const mark_ = (tag: "b" | "i" | "u" | "s", text: string) => h(tag, {}, text);

/** Das Zeichen je Funktion, in der Leiste wie in den Einstellungen. */
export function toolIcon(id: string): Node | string {
  switch (id) {
    case "style": return "¶";
    case "bold": return mark_("b", "F");
    case "italic": return mark_("i", "K");
    case "underline": return mark_("u", "U");
    case "strike": return mark_("s", "S");
    case "superscript": return "x²";
    case "subscript": return "x₂";
    case "color": return h("span", { class: "text-color" }, "A");
    case "marker": return h("span", { class: "marker-icon" }, "ab");
    case "font": return "Aa";
    case "clear": return h("s", {}, "Tx");
    case "left": case "center": case "right": case "justify": return alignIcon(id);
    case "outdent": return "⇤";
    case "indent": return "⇥";
    case "bullets": return "•";
    case "numbers": return "1.";
    case "tasks": return "☑";
    case "quote": return "❝";
    case "code": return "‹›";
    case "codeblock": return "{ }";
    case "table": return "⊞";
    case "rule": return "—";
    case "pagebreak": return "⤓";
    case "link": return "🔗";
    case "file": return "📎";
    case "date": return "📅";
    case "undo": return "↶";
    default: return "↷";
  }
}

/** Alles, was sich in der Leiste ausblenden lässt, in ihrer Reihenfolge. */
export const TOOLS: [string, string][] = [
  ["style", t("Absatzformat")],
  ["bold", t("Fett")],
  ["italic", t("Kursiv")],
  ["underline", t("Unterstrichen")],
  ["strike", t("Durchgestrichen")],
  ["superscript", t("Hochgestellt")],
  ["subscript", t("Tiefgestellt")],
  ["color", t("Textfarbe")],
  ["marker", t("Textmarker")],
  ["font", t("Schriftart und Schriftgröße")],
  ["clear", t("Formatierung entfernen")],
  ["left", t("Linksbündig")],
  ["center", t("Zentriert")],
  ["right", t("Rechtsbündig")],
  ["justify", t("Blocksatz")],
  ["outdent", t("Einzug verkleinern")],
  ["indent", t("Einzug vergrößern")],
  ["bullets", t("Aufzählung")],
  ["numbers", t("Nummerierung")],
  ["tasks", t("Aufgabenliste")],
  ["quote", t("Zitat")],
  ["code", t("Code im Text")],
  ["codeblock", t("Codeblock")],
  ["table", t("Tabelle einfügen")],
  ["rule", t("Trennlinie")],
  ["pagebreak", t("Seitenumbruch")],
  ["link", "Link"],
  ["file", t("Bild oder Datei einfügen")],
  ["date", t("Datum einfügen")],
  ["undo", t("Rückgängig")],
  ["redo", t("Wiederholen")],
];

export function toolbar(editor: Editor, pickFiles: () => void, editImage: (action: "left" | "right" | "crop") => unknown) {
  const chain = () => editor.chain().focus();
  const buttons: { el: HTMLButtonElement; active: () => boolean }[] = [];
  const button = (label: Node | string, title: string, run: () => unknown, active?: () => boolean) => {
    const el = h("button", { type: "button", title, "aria-label": title, onmousedown: (e: Event) => e.preventDefault(), onclick: run }, label);
    if (active) buttons.push({ el, active });
    return el;
  };
  const mark = (name: string) => () => editor.isActive(name);
  const dropdown = (label: Node | string, title: string, items: () => Parameters<typeof menuBelow>[1]) => {
    const el: HTMLButtonElement = button(label, title, () => menuBelow(anchor(el), items()));
    return el;
  };

  /** Ausgeblendete Knöpfe haben keinen Platz am Bildschirm; ihr Menü öffnet dann bei „…“. */
  const anchor = (el: HTMLElement) => (el.hidden ? more : el);

  const style = h("button", { type: "button", class: "style", title: t("Absatzformat"), onmousedown: (e: Event) => e.preventDefault() });
  style.onclick = () =>
    menuBelow(anchor(style), [
      { label: t("Text"), run: () => chain().setParagraph().run() },
      ...([1, 2, 3, 4, 5, 6] as const).map((level) => ({ label: t("Überschrift {0}", level), hint: keyLabel(`Mod+Alt+${level}`), run: () => chain().setHeading({ level }).run() })),
    ]);

  async function link() {
    const current = editor.getAttributes("link").href ?? "";
    const url = await ask(t("Link-Adresse"), current || "https://", t("Übernehmen"));
    if (url === null) return;
    if (url === "https://") chain().unsetLink().run();
    else if (editor.state.selection.empty && !current) chain().insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] }).run();
    else chain().extendMarkRange("link").setLink({ href: url }).run();
  }

  function move(axis: "row" | "column", delta: number) {
    const rect = selectedRect(editor.state);
    const map: TableMap = rect.map;
    const from = axis === "row" ? rect.top : rect.left;
    const to = from + delta;
    // Die erste Zeile ist in Markdown immer die Kopfzeile.
    if (to < (axis === "row" ? 1 : 0) || to >= (axis === "row" ? map.height : map.width) || (axis === "row" && from === 0)) return;
    const command = axis === "row" ? moveTableRow : moveTableColumn;
    command({ from, to })(editor.state, editor.view.dispatch);
    editor.commands.focus();
  }

  const alignColumn = (value: string | null) => {
    const rect = selectedRect(editor.state);
    const tr = editor.state.tr;
    for (const pos of rect.map.cellsInRect({ left: rect.left, right: rect.right, top: 0, bottom: rect.map.height }))
      tr.setNodeAttribute(rect.tableStart + pos, "align", value);
    editor.view.dispatch(tr);
    editor.commands.focus();
  };

  const share = h("select", { "aria-label": t("Breite der Tabelle"), title: t("Breite der Tabelle; schmale Tabellen hintereinander stehen nebeneinander"), onchange: () => setShare(editor, Number(share.value)) },
    ...SHARES.map((n) => h("option", { value: String(n) }, `${n} %`)));

  const table = h("div", { class: "tools table-tools", hidden: true, role: "toolbar", "aria-label": t("Tabelle") },
    h("span", {}, t("Zeile")),
    button("+", t("Zeile darunter einfügen"), () => chain().addRowAfter().run()),
    button("−", t("Zeile löschen"), () => chain().deleteRow().run()),
    button("↑", t("Zeile nach oben"), () => move("row", -1)),
    button("↓", t("Zeile nach unten"), () => move("row", 1)),
    button(t("Einfärben"), t("Zeile wie eine Kopfzeile einfärben, oder Einfärbung entfernen"), () => shadeRows(editor)),
    h("span", {}, t("Spalte")),
    button("+", t("Spalte rechts einfügen"), () => chain().addColumnAfter().run()),
    button("−", t("Spalte löschen"), () => chain().deleteColumn().run()),
    button("←", t("Spalte nach links"), () => move("column", -1)),
    button("→", t("Spalte nach rechts"), () => move("column", 1)),
    h("span", { class: "sep" }),
    button(alignIcon("left"), t("Spalte linksbündig"), () => alignColumn(null)),
    button(alignIcon("center"), t("Spalte zentriert"), () => alignColumn("center")),
    button(alignIcon("right"), t("Spalte rechtsbündig"), () => alignColumn("right")),
    h("span", { class: "sep" }),
    button(t("Tabelle löschen"), t("Tabelle löschen"), () => chain().deleteTable().run()),
    h("span", { class: "sep" }),
    h("span", {}, t("Breite")),
    share,
    h("span", { class: "sep" }),
    button(t("Absatz davor"), t("Leeren Absatz vor der Tabelle einfügen"), () => paragraphBesideTable(editor, true)),
    button(t("Absatz danach"), t("Leeren Absatz nach der Tabelle einfügen"), () => paragraphBesideTable(editor, false)));

  const picture = () => {
    const { selection } = editor.state;
    return selection instanceof NodeSelection && selection.node.type.name === "image" ? selection : null;
  };
  const setPicture = (attrs: Record<string, unknown>) => {
    const selection = picture();
    if (!selection) return;
    const tr = editor.state.tr.setNodeMarkup(selection.from, undefined, { ...selection.node.attrs, ...attrs });
    editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, selection.from)));
    editor.view.focus();
  };
  const align = (label: string, title: string, value: string | null) => button(label, title, () => setPicture({ align: value }), () => !!picture() && picture()!.node.attrs.align === value);
  const size = (percent: number) =>
    button(`${percent} %`, t("Breite {0} %", percent), () => {
      const column = parseFloat(getComputedStyle(editor.view.dom).width);
      setPicture({ width: Math.round((column * percent) / 100) });
    });
  const imageTools = h("div", { class: "tools table-tools", hidden: true, role: "toolbar", "aria-label": t("Bild") },
    h("span", {}, t("Bild")),
    align(t("Im Text"), t("Bild steht in der Zeile"), null),
    align(t("◧ Links"), t("Links, Text fließt rechts vorbei"), "left"),
    align(t("▣ Mitte"), t("Zentriert, ohne Text daneben"), "center"),
    align(t("◨ Rechts"), t("Rechts, Text fließt links vorbei"), "right"),
    h("span", {}, t("Größe")),
    size(25), size(50), size(75), size(100),
    button("Original", t("Originalgröße"), () => setPicture({ width: null })),
    button(rotateIcon("left"), t("Nach links drehen"), () => editImage("left")),
    button(rotateIcon("right"), t("Nach rechts drehen"), () => editImage("right")),
    button(t("Zuschneiden …"), t("Bild zuschneiden"), () => editImage("crop")),
    h("span", {}, t("Größe auch an der Ecke ziehen.")));

  const sep = () => h("span", { class: "sep" });
  /** [Kennung, Knopf]; ohne Kennung ein Trennstrich. */
  const entries: [string | null, HTMLElement][] = [
    ["style", style],
    ["bold", button(toolIcon("bold"), t("Fett ({0})", keyLabel("Mod+B")), () => chain().toggleBold().run(), mark("bold"))],
    ["italic", button(toolIcon("italic"), t("Kursiv ({0})", keyLabel("Mod+I")), () => chain().toggleItalic().run(), mark("italic"))],
    ["underline", button(toolIcon("underline"), t("Unterstrichen ({0})", keyLabel("Mod+U")), () => chain().toggleUnderline().run(), mark("underline"))],
    ["strike", button(toolIcon("strike"), t("Durchgestrichen"), () => chain().toggleStrike().run(), mark("strike"))],
    ["superscript", button(toolIcon("superscript"), t("Hochgestellt"), () => chain().toggleMark("superscript").run(), mark("superscript"))],
    ["subscript", button(toolIcon("subscript"), t("Tiefgestellt"), () => chain().toggleMark("subscript").run(), mark("subscript"))],
    [null, sep()],
    ["color", dropdown(toolIcon("color"), t("Textfarbe"), () => colorMenu(editor))],
    ["marker", dropdown(toolIcon("marker"), t("Textmarker"), () => markerMenu(editor))],
    ["font", dropdown(toolIcon("font"), t("Schriftart und Schriftgröße"), () => fontMenu(editor))],
    ["clear", button(toolIcon("clear"), t("Formatierung entfernen"), () => clearFormat(editor))],
    [null, sep()],
    ...([["left", null, t("Linksbündig")], ["center", "center", t("Zentriert")], ["right", "right", t("Rechtsbündig")], ["justify", "justify", t("Blocksatz")]] as const).map(([icon, value, label]): [string, HTMLElement] =>
      [icon, button(alignIcon(icon), label, () => setAlign(editor, value), () => !!value && editor.isActive({ align: value }))]),
    ["outdent", button(toolIcon("outdent"), t("Einzug verkleinern"), () => indent(editor, -1))],
    ["indent", button(toolIcon("indent"), t("Einzug vergrößern"), () => indent(editor, 1))],
    [null, sep()],
    ["bullets", button(toolIcon("bullets"), t("Aufzählung"), () => chain().toggleBulletList().run(), mark("bulletList"))],
    ["numbers", button(toolIcon("numbers"), t("Nummerierung"), () => chain().toggleOrderedList().run(), mark("orderedList"))],
    ["tasks", button(toolIcon("tasks"), t("Aufgabenliste"), () => chain().toggleTaskList().run(), mark("taskList"))],
    ["quote", button(toolIcon("quote"), t("Zitat"), () => chain().toggleBlockquote().run(), mark("blockquote"))],
    [null, sep()],
    ["code", button(toolIcon("code"), t("Code im Text"), () => chain().toggleCode().run(), mark("code"))],
    ["codeblock", button(toolIcon("codeblock"), t("Codeblock"), () => toggleCodeBlock(editor) || toast(t("Die Markierung enthält Bilder und kann kein Codeblock werden.")), mark("codeBlock"))],
    ["table", button(toolIcon("table"), t("Tabelle einfügen"), () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())],
    ["rule", button(toolIcon("rule"), t("Trennlinie"), () => chain().setHorizontalRule().run())],
    ["pagebreak", button(toolIcon("pagebreak"), t("Seitenumbruch (für Druck und PDF)"), () => chain().insertContent({ type: "pageBreak" }).run())],
    ["link", button(toolIcon("link"), "Link", link, mark("link"))],
    ["file", button(toolIcon("file"), t("Bild oder Datei einfügen"), pickFiles)],
    ["date", dropdown(toolIcon("date"), t("Datum einfügen"), () => [
      { label: t("Datum"), run: () => insertDate(editor, false) },
      { label: t("Datum und Uhrzeit"), run: () => insertDate(editor, true) },
    ])],
    [null, sep()],
    ["undo", button(toolIcon("undo"), t("Rückgängig ({0})", keyLabel("Mod+Z")), () => chain().undo().run())],
    ["redo", button(toolIcon("redo"), t("Wiederholen"), () => chain().redo().run())],
  ];

  let hidden: string[] = [];
  const more: HTMLButtonElement = button("…", t("Weitere Funktionen"), () =>
    menuBelow(more, entries.flatMap(([id, el]) => {
      const name = TOOLS.find(([key]) => key === id)?.[1];
      return id && name && hidden.includes(id) ? [{ label: name, hint: el.classList.contains("on") ? "✓" : "", run: () => el.click() }] : [];
    })));
  more.classList.add("more");
  const main = h("div", { class: "tools", role: "toolbar", "aria-label": t("Formatierung") }, ...entries.map(([, el]) => el), more);

  /** Trennstriche stehen nur zwischen zwei sichtbaren Gruppen. */
  function setHidden(ids: string[]) {
    hidden = ids;
    let pending: HTMLElement | null = null;
    let seen = false;
    for (const [id, el] of entries) {
      if (id) {
        el.hidden = ids.includes(id);
        if (el.hidden) continue;
        if (pending) pending.hidden = false;
        pending = null;
        seen = true;
      } else {
        el.hidden = true;
        if (seen) pending = el;
      }
    }
    more.hidden = !TOOLS.some(([id]) => ids.includes(id));
  }
  setHidden([]);

  return {
    element: h("div", { class: "toolbar" }, main, table, imageTools),
    link,
    setHidden,
    update() {
      for (const b of buttons) {
        const on = b.active();
        b.el.classList.toggle("on", on);
        b.el.setAttribute("aria-pressed", String(on));
      }
      const level = editor.getAttributes("heading").level;
      style.textContent = (editor.isActive("heading") ? t("Überschrift {0}", level) : t("Text")) + " ▾";
      table.hidden = !editor.isActive("table");
      if (!table.hidden) share.value = String(shareOf(editor));
      imageTools.hidden = !picture();
    },
  };
}
