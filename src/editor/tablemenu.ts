// Rechtsklick in einer Tabelle: Zeilen und Spalten markieren, einfügen und löschen.
import type { Editor } from "@tiptap/core";
import { CellSelection, cellAround, selectedRect } from "@tiptap/pm/tables";
import { t } from "../i18n";
import { keyLabel, type MenuItem } from "../ui/dom";
import { paragraphBesideTable } from "./editor";
import { clearFormat, colorMenu, markerMenu } from "./format";

const separator: MenuItem = { label: "", separator: true };

/**
 * Setzt die Auswahl für den Rechtsklick: eine Markierung mehrerer Zellen bleibt, wenn in sie
 * geklickt wurde, sonst kommt die Schreibmarke in die angeklickte Zelle.
 */
export function aimAtCell(editor: Editor, cell: Element, marked: CellSelection | null) {
  const pos = editor.view.posAtDOM(cell, 0);
  let inside = false;
  marked?.forEachCell((node, start) => (inside ||= pos > start && pos < start + node.nodeSize));
  if (marked && inside) editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, marked.$anchorCell.pos, marked.$headCell.pos)));
  else editor.commands.setTextSelection(pos + 1);
  window.getSelection()?.removeAllRanges();
  editor.view.focus();
}

function select(editor: Editor, what: "row" | "column" | "table") {
  const $cell = cellAround(editor.state.selection.$from) ?? (editor.state.selection as CellSelection).$anchorCell;
  if (!$cell) return;
  let selection: CellSelection;
  if (what === "row") selection = CellSelection.rowSelection($cell);
  else if (what === "column") selection = CellSelection.colSelection($cell);
  else {
    const { map, tableStart } = selectedRect(editor.state);
    selection = CellSelection.create(editor.state.doc, tableStart + map.map[0], tableStart + map.map[map.map.length - 1]);
  }
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  editor.view.focus();
}

export const SHARES = [100, 75, 66, 50, 33, 25];

/** Breite der Tabelle in Prozent; 100 ist die volle Breite. */
export function setShare(editor: Editor, share: number) {
  const { tableStart } = selectedRect(editor.state);
  editor.view.dispatch(editor.state.tr.setNodeAttribute(tableStart - 1, "share", share < 100 ? share : null));
  editor.view.focus();
}

export const shareOf = (editor: Editor): number => selectedRect(editor.state).table.attrs.share ?? 100;

/** Färbt die Zeilen der Auswahl wie eine Kopfzeile ein, oder nimmt das wieder zurück. */
export function shadeRows(editor: Editor) {
  const { map, table, tableStart, top, bottom } = selectedRect(editor.state);
  const shade = !rowsShaded(editor);
  const tr = editor.state.tr;
  for (let row = 0, pos = tableStart; row < map.height; pos += table.child(row).nodeSize, row++)
    if (row >= top && row < bottom) tr.setNodeAttribute(pos, "shade", shade);
  editor.view.dispatch(tr);
  editor.view.focus();
}

export function rowsShaded(editor: Editor): boolean {
  const { table, top, bottom } = selectedRect(editor.state);
  for (let row = top; row < bottom; row++) if (!table.child(row).attrs.shade) return false;
  return true;
}

export function tableMenu(editor: Editor): (MenuItem | false)[] {
  const chain = () => editor.chain().focus();
  const marked = editor.state.selection instanceof CellSelection;
  const { top, bottom, left, right } = selectedRect(editor.state);
  const rows = bottom - top;
  const columns = right - left;
  return [
    { label: rowsShaded(editor) ? t("Einfärbung entfernen") : rows > 1 ? t("{0} Zeilen einfärben", rows) : t("Zeile einfärben"), run: () => shadeRows(editor) },
    separator,
    { label: t("Zeile markieren"), run: () => select(editor, "row") },
    { label: t("Spalte markieren"), run: () => select(editor, "column") },
    { label: t("Tabelle markieren"), run: () => select(editor, "table") },
    separator,
    // Die erste Zeile ist in Markdown immer die Kopfzeile; darüber kann nichts stehen.
    top > 0 && { label: t("Zeile darüber einfügen"), run: () => chain().addRowBefore().run() },
    { label: t("Zeile darunter einfügen"), run: () => chain().addRowAfter().run() },
    { label: t("Spalte links einfügen"), run: () => chain().addColumnBefore().run() },
    { label: t("Spalte rechts einfügen"), run: () => chain().addColumnAfter().run() },
    separator,
    marked && { label: t("Kopieren"), hint: keyLabel("Mod+C"), run: () => (editor.commands.focus(), document.execCommand("copy")) },
    marked && { label: t("Fett"), run: () => chain().toggleBold().run() },
    marked && { label: t("Kursiv"), run: () => chain().toggleItalic().run() },
    ...(marked ? [...colorMenu(editor), ...markerMenu(editor), { label: t("Formatierung entfernen"), run: () => clearFormat(editor) }, separator] : []),
    { label: rows > 1 ? t("{0} Zeilen löschen", rows) : t("Zeile löschen"), run: () => chain().deleteRow().run() },
    { label: columns > 1 ? t("{0} Spalten löschen", columns) : t("Spalte löschen"), run: () => chain().deleteColumn().run() },
    { label: t("Tabelle löschen"), danger: true, run: () => chain().deleteTable().run() },
    separator,
    shareOf(editor) !== 50 && { label: t("Halbe Breite (nebeneinander)"), run: () => setShare(editor, 50) },
    shareOf(editor) !== 100 && { label: t("Volle Breite"), run: () => setShare(editor, 100) },
    separator,
    { label: t("Absatz davor"), run: () => paragraphBesideTable(editor, true) },
    { label: t("Absatz danach"), run: () => paragraphBesideTable(editor, false) },
  ];
}
