// Baut aus dem Editor-Dokument eine pdfmake-Beschreibung (ohne DOM, testbar).
import type { Node as PMNode } from "@tiptap/pm/model";
import { isExternal } from "../core/paths";
import { lowlight } from "../markdown/schema";

export interface PdfSettings { size: "A4" | "A5" | "LETTER"; landscape: boolean; margin: number; fontSize: number }
export const DEFAULT_PDF: PdfSettings = { size: "A4", landscape: false, margin: 20, fontSize: 11 };
export type Picture = { data: string; width: number; height: number };

const SIZES = { A4: [595.28, 841.89], A5: [419.53, 595.28], LETTER: [612, 792] };
const MM = 72 / 25.4;
const COLORS: Record<string, string> = { keyword: "#a626a4", string: "#2e7d32", number: "#986801", comment: "#8a8f98", title: "#2457c5", built_in: "#0b7285", literal: "#986801", type: "#0b7285", attr: "#986801", meta: "#8a8f98" };

const hex = (color: string) => {
  const rgb = color.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/i);
  return rgb ? "#" + rgb.slice(1).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("") : color;
};

/** Schriftgröße der Notiz ("1.25em", "18px") bezogen auf die Grundschrift des Ausdrucks. */
const scaled = (size: string, base: number) => {
  const n = parseFloat(size);
  if (size.endsWith("em")) return base * n;
  if (size.endsWith("%")) return (base * n) / 100;
  return size.endsWith("pt") ? n : (base * n) / 15;
};

/** Sehr lange Wörter bekommen Umbruchstellen, sonst laufen sie über den Rand. */
export const breakable = (text: string, max = 28) =>
  text.replace(new RegExp(`\\S{${max + 1},}`, "g"), (word) => word.match(new RegExp(`.{1,${max}}`, "gu"))!.join("\u200B"));

function chunk(text: string, width: number) {
  const chars = [...text];
  const out: string[] = [];
  for (let i = 0; i < chars.length || !out.length; i += width) out.push(chars.slice(i, i + width).join(""));
  return out;
}

export function pageGeometry(s: PdfSettings) {
  let [w, h] = SIZES[s.size];
  if (s.landscape) [w, h] = [h, w];
  const margin = s.margin * MM;
  return { width: w - 2 * margin, height: h - 2 * margin, margin };
}

export function toPdfDefinition(doc: PMNode, title: string, pictures: Map<string, Picture>, settings: PdfSettings): any {
  const page = pageGeometry(settings);

  const picture = (node: PMNode, width: number) => {
    const p = pictures.get(node.attrs.src);
    if (!p) return { text: `[Bild: ${node.attrs.alt || node.attrs.src}]`, italics: true, color: "#777" };
    // Bildschirmpixel → PDF-Punkte, nie breiter als der Platz und nie höher als eine Seite.
    let w = Math.min((node.attrs.width ?? p.width) * 0.75, width);
    const maxHeight = page.height * 0.95;
    if ((w * p.height) / p.width > maxHeight) w = (maxHeight * p.width) / p.height;
    return { image: p.data, width: w, margin: [0, 2, 0, 6], alignment: node.attrs.align === "center" ? "center" : "left" };
  };

  const run = (node: PMNode): any => {
    const style: any = {};
    let text = node.isText ? node.text! : node.type.name === "wikiLink" ? node.attrs.target.split("|").pop() : node.type.name === "rawInline" ? node.attrs.value : "\n";
    const decoration: string[] = [];
    for (const m of node.marks) {
      if (m.type.name === "textStyle") {
        if (m.attrs.color) style.color = hex(m.attrs.color);
        if (m.attrs.fontSize) style.fontSize = scaled(m.attrs.fontSize, settings.fontSize);
        if (/mono|menlo|consolas|courier/i.test(m.attrs.fontFamily ?? "")) style.font = "Mono";
      }
      if (m.type.name === "highlight") style.background = m.attrs.color ? hex(m.attrs.color) : "#ffe864";
      if (m.type.name === "superscript") style.sup = true;
      if (m.type.name === "subscript") style.sub = true;
      if (m.type.name === "bold") style.bold = true;
      if (m.type.name === "italic") style.italics = true;
      if (m.type.name === "underline") decoration.push("underline");
      if (m.type.name === "strike") decoration.push("lineThrough");
      if (m.type.name === "code") Object.assign(style, { font: "Mono", background: "#eef0f3", fontSize: settings.fontSize * 0.9 });
      if (m.type.name === "link") {
        const href = m.attrs.href as string;
        if (/^(https?|mailto):/i.test(href)) {
          style.link = href;
          style.color = "#1a56db";
          decoration.push("underline");
        } else if (!isExternal(href)) text = `${text} (Anhang)`;
      }
    }
    if (decoration.length) style.decoration = decoration;
    return { text: breakable(text), ...style };
  };

  /** Ein Absatz wird an Bildern geteilt, weil pdfmake keine Bilder im Fließtext kennt. */
  const inline = (node: PMNode, width: number, extra: object = {}): any[] => {
    const out: any[] = [];
    let text: any[] = [];
    // Ausrichtung und Einzug des Absatzes.
    const { align, indent } = node.attrs;
    if (align) extra = { ...extra, alignment: align };
    if (indent) {
      const [left, top, right, bottom] = (extra as { margin?: number[] }).margin ?? [0, 0, 0, 6];
      extra = { ...extra, margin: [left + indent * 2 * settings.fontSize, top, right, bottom] };
    }
    const flush = () => {
      if (text.length) out.push({ text, margin: [0, 0, 0, 6], ...extra });
      text = [];
    };
    node.forEach((c) => {
      if (c.type.name === "image") {
        flush();
        out.push(picture(c, width));
      } else text.push(run(c));
    });
    flush();
    return out.length ? out : [{ text: " ", margin: [0, 0, 0, 6] }];
  };

  const code = (source: string, language: string | null, width: number) => {
    const size = settings.fontSize * 0.82;
    const perLine = Math.max(20, Math.floor((width - 16) / (size * 0.61)));
    let tree: any = null;
    if (language && lowlight.registered(language)) tree = lowlight.highlight(language, source);
    const lines: any[][] = [[]];
    const walk = (n: any, color?: string) => {
      if (n.type === "text") {
        n.value.split("\n").forEach((part: string, i: number) => {
          if (i) lines.push([]);
          if (part) lines[lines.length - 1].push({ text: part, color });
        });
      } else {
        const cls = n.properties?.className?.[0]?.replace("hljs-", "");
        n.children.forEach((c: any) => walk(c, COLORS[cls] ?? color));
      }
    };
    if (tree) walk(tree);
    else walk({ type: "text", value: source });
    // Eine Tabellenzeile je Quellzeile: so bricht der Block sauber über Seiten um.
    const rows = lines.flatMap((parts) => {
      const visual: any[][] = [[]];
      let used = 0;
      for (const part of parts) {
        let rest = [...part.text.replace(/\t/g, "    ")];
        while (rest.length) {
          if (used >= perLine) {
            visual.push([]);
            used = 0;
          }
          const take = rest.slice(0, perLine - used);
          rest = rest.slice(take.length);
          used += take.length;
          visual[visual.length - 1].push({ text: take.join(""), color: part.color });
        }
      }
      return visual.map((v) => [{ text: v.length ? v : " ", font: "Mono", fontSize: size, preserveLeadingSpaces: true, lineHeight: 1.1 }]);
    });
    return {
      table: { widths: ["*"], body: rows },
      layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => "#f4f5f7", paddingTop: (i: number) => (i ? 0 : 6), paddingBottom: (i: number, node: any) => (i === node.table.body.length - 1 ? 6 : 0) },
      margin: [0, 2, 0, 8],
    };
  };

  /** Von Hand gezogene Breiten (Pixel → Punkt) übernehmen, notfalls auf die Seite verkleinert. */
  const columnWidths = (node: PMNode, available: number) => {
    const widths: (number | "*")[] = [];
    node.child(0).forEach((cell) => widths.push(cell.attrs.colwidth?.[0] ? cell.attrs.colwidth[0] * 0.75 : "*"));
    const fixed = widths.reduce<number>((sum, w) => sum + (w === "*" ? 0 : w), 0);
    // Automatische Spalten behalten mindestens einen kleinen Platz.
    const room = available - widths.filter((w) => w === "*").length * 40;
    return fixed > room ? widths.map((w) => (w === "*" ? w : (w * room) / fixed)) : widths;
  };

  const table = (node: PMNode, width: number): any => {
    const columns = node.child(0).childCount;
    const cellWidth = width / columns - 9;
    const body: any[] = [];
    node.forEach((row, _, r) => {
      const cells: any[] = [];
      row.forEach((cell) => {
        const stack: any[] = [];
        cell.forEach((p) => stack.push(...inline(p, cellWidth, { margin: [0, 0, 0, 0], alignment: cell.attrs.align ?? "left", bold: r === 0 })));
        cells.push({ stack });
      });
      // Eingefärbte Zeilen sehen wie die Kopfzeile aus.
      if (row.attrs.shade) cells.forEach((c) => c.stack.forEach((part: any) => (part.bold = true)));
      body.push(cells);
    });
    return {
      table: { headerRows: 1, widths: columnWidths(node, width - columns * 9), body, dontBreakRows: false },
      layout: { hLineColor: () => "#bbb", vLineColor: () => "#bbb", hLineWidth: () => 0.5, vLineWidth: () => 0.5, fillColor: (i: number) => (i === 0 || node.child(i).attrs.shade ? "#f0f1f4" : null) },
      fontSize: columns > 6 ? settings.fontSize * 0.75 : undefined,
      margin: [0, 2, 0, 8],
    };
  };

  const floated = (node: PMNode) => {
    let found: PMNode | null = null;
    if (node.type.name === "paragraph") node.forEach((c) => (found ??= c.type.name === "image" && /^(left|right)$/.test(c.attrs.align ?? "") ? c : null));
    return found as PMNode | null;
  };

  /**
   * pdfmake kennt keinen Textumfluss. Bild und so viele folgende Absätze, wie daneben passen,
   * werden deshalb als zwei Spalten gesetzt.
   */
  const beside = (parent: PMNode, start: number, image: PMNode, width: number) => {
    const drawn = picture(image, width * 0.6);
    const imageWidth = drawn.width ?? width * 0.4;
    const p = pictures.get(image.attrs.src);
    const imageHeight = p ? (imageWidth * p.height) / p.width : settings.fontSize * 3;
    const textWidth = width - imageWidth - 12;
    const texts: any[] = [];
    let used = 0;
    let i = start;
    for (; i < parent.childCount && used < imageHeight; i++) {
      const node = parent.child(i);
      if (i > start && (node.type.name !== "paragraph" || floated(node))) break;
      const rest: PMNode[] = [];
      node.forEach((c) => c !== image && rest.push(c));
      if (!rest.length) continue;
      const copy = node.type.create(node.attrs, rest);
      texts.push(...inline(copy, textWidth));
      used += Math.ceil((copy.textContent.length * settings.fontSize * 0.55) / textWidth || 1) * settings.fontSize * 1.3 + 6;
    }
    const column = { width: imageWidth, stack: [drawn] };
    const text = { width: "*", stack: texts };
    return { block: { columns: image.attrs.align === "left" ? [column, text] : [text, column], columnGap: 12, margin: [0, 0, 0, 4] }, next: Math.max(i, start + 1) };
  };

  /**
   * Schmale Tabellen hintereinander stehen wie im Editor nebeneinander, solange ihre Anteile
   * zusammen in eine Zeile passen.
   */
  const narrowTables = (parent: PMNode, start: number, width: number) => {
    const columns: any[] = [];
    let used = 0;
    let i = start;
    for (; i < parent.childCount; i++) {
      const node = parent.child(i);
      const share: number | undefined = node.type.name === "table" ? node.attrs.share : undefined;
      if (!share || used + share > 100) break;
      used += share;
      const own = (width * share) / 100 - 12;
      columns.push({ width: own, stack: [table(node, own)] });
    }
    return { block: { columns, columnGap: 12 }, next: i };
  };

  const blocks = (parent: PMNode, width: number): any[] => {
    const out: any[] = [];
    for (let i = 0; i < parent.childCount; ) {
      const image = floated(parent.child(i));
      if (parent.child(i).type.name === "table" && parent.child(i).attrs.share) {
        const { block: row, next } = narrowTables(parent, i, width);
        out.push(row);
        i = next;
      } else if (image && pictures.has(image.attrs.src)) {
        const { block: columns, next } = beside(parent, i, image, width);
        out.push(columns);
        i = next;
      } else out.push(...block(parent.child(i++), width));
    }
    return out;
  };

  const block = (node: PMNode, width: number): any[] => {
    switch (node.type.name) {
      case "paragraph":
        return inline(node, width);
      case "heading": {
        const scale = [1.9, 1.55, 1.3, 1.15, 1.05, 1][node.attrs.level - 1];
        return inline(node, width, { fontSize: settings.fontSize * scale, bold: true, margin: [0, 8, 0, 5], headlineLevel: node.attrs.level });
      }
      case "bulletList":
        return [{ ul: items(node, width), margin: [0, 0, 0, 6] }];
      case "orderedList":
        return [{ ol: items(node, width), start: node.attrs.start, margin: [0, 0, 0, 6] }];
      case "taskList": {
        const rows: any[] = [];
        node.forEach((item) => rows.push({ columns: [{ text: item.attrs.checked ? "☑" : "☐", width: 16 }, { stack: blocks(item, width - 20), width: "*" }], columnGap: 4 }));
        return rows;
      }
      case "blockquote":
        return [{
          table: { widths: ["*"], body: [[{ stack: blocks(node, width - 16), color: "#555" }]] },
          layout: { hLineWidth: () => 0, vLineWidth: (i: number) => (i === 0 ? 2.5 : 0), vLineColor: () => "#c5c8cf", paddingLeft: () => 10 },
          margin: [0, 0, 0, 6],
        }];
      case "codeBlock":
        return [code(node.textContent, node.attrs.language, width)];
      case "rawBlock":
        // Reine Kommentare erscheinen nicht im Ausdruck.
        return /^\s*<!--[\s\S]*-->\s*$/.test(node.textContent) ? [] : [code(node.textContent, null, width)];
      case "horizontalRule":
        return [{ canvas: [{ type: "line", x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.7, lineColor: "#bbb" }], margin: [0, 6, 0, 10] }];
      case "pageBreak":
        return [{ text: "", pageBreak: "after" }];
      case "table":
        return [table(node, width)];
      default:
        return [];
    }
  };

  const items = (list: PMNode, width: number) => {
    const out: any[] = [];
    list.forEach((item) => out.push({ stack: blocks(item, width - 18) }));
    return out;
  };

  return {
    info: { title },
    pageSize: settings.size,
    pageOrientation: settings.landscape ? "landscape" : "portrait",
    pageMargins: page.margin,
    defaultStyle: { font: "Sans", fontSize: settings.fontSize, lineHeight: 1.2 },
    content: blocks(doc, page.width),
    // Überschriften nicht allein am Seitenende stehen lassen.
    pageBreakBefore: (node: any, query: any) => !!node.headlineLevel && query.getFollowingNodesOnPage().length === 0,
  };
}
