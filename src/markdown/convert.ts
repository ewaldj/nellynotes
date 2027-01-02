// Verlustfreie Umwandlung Markdown ⇄ Editor.
// 1. Unveränderte Blöcke werden aus dem Originaltext zurückgeschrieben.
// 2. Blöcke, die sich nicht exakt abbilden lassen, werden zu "rawBlock".
import type { JSONContent } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Root, RootContent } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { HTML_MARKS, blockComment, closeTag, openTag, parseBlockStyle, parseTag } from "./format";

type Md = any;
type Mark = { type: string; attrs?: Record<string, any> };

const parser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(remarkMath);
const docParser = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkMath)
  .use(remarkFrontmatter, ["yaml", "toml"]);
const printer = unified()
  .use(remarkGfm, { singleTilde: false })
  .use(remarkMath)
  .use(remarkStringify, {
    bullet: "-",
    emphasis: "*",
    strong: "*",
    rule: "-",
    fences: true,
    listItemIndent: "one",
    resourceLink: false,
  });

/** GFM erkennt eine Aufgabe ohne Text ("- [ ]") nicht; ohne dies erschiene "[ ]" als Aufzählungstext. */
function emptyTasks(node: Md) {
  const first = node.type === "listItem" && typeof node.checked !== "boolean" ? node.children[0] : null;
  if (first?.type === "paragraph" && first.children.length === 1 && first.children[0].type === "text") {
    const m = first.children[0].value.match(/^\[([ xX])\]$/);
    if (m) {
      node.checked = m[1] !== " ";
      first.children = [];
    }
  }
  node.children?.forEach(emptyTasks);
}

function parse(processor: typeof parser | typeof docParser, text: string): Root {
  const tree = processor.parse(text) as Root;
  emptyTasks(tree);
  return tree;
}

export const parseMarkdown = (text: string) => parse(parser, text);

const PAGEBREAK = /^<!--\s*pagebreak\s*-->$/i;
// Markdown kennt keine Spaltenbreiten; sie stehen als unsichtbarer Kommentar vor der Tabelle (0 = automatisch).
/** "breite:" ist die Breite der Tabelle in Prozent, "spalten:" die der Spalten, "zeilen:" die eingefärbten Zeilen (ab 1). */
const TABLE = /^<!--(?=\s*(?:breite|spalten|zeilen):)(?:\s*breite:\s*([1-9]\d)\s*%)?(?:\s*;)?(?:\s*spalten:\s*(\d+(?:\s*,\s*\d+)*))?(?:\s*;)?(?:\s*zeilen:\s*(\d+(?:\s*,\s*\d+)*))?\s*-->$/i;

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return m ? decodeEntities(m[2] ?? m[3]) : null;
}
const decodeEntities = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const encodeEntities = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Nur einfache <img>-Angaben (src, alt, title, width) gelten als Bild. */
function htmlImage(html: string): JSONContent | null {
  const m = html.trim().match(/^<img((?:\s+[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>$/i);
  if (!m) return null;
  const names = [...m[1].matchAll(/\s([a-z-]+)\s*=\s*(?:"[^"]*"|'[^']*')/gi)].map((x) => x[1].toLowerCase());
  if (names.some((n) => !["src", "alt", "title", "width", "align"].includes(n))) return null;
  const src = attr(html, "src");
  const width = attr(html, "width");
  const align = attr(html, "align");
  if (!src || (width && !/^\d+$/.test(width)) || (align && !/^(left|right|center)$/.test(align))) return null;
  return { type: "image", attrs: { src, alt: attr(html, "alt"), title: attr(html, "title"), width: width ? Number(width) : null, align } };
}

// ---------------------------------------------------------------- Markdown → Editor

class Unsupported extends Error {}

function textNodes(value: string, marks: Mark[], out: JSONContent[]) {
  const code = marks.some((m) => m.type === "code");
  const parts = code ? [value] : value.split(/(\[\[[^[\]\n]+\]\])/);
  for (const part of parts) {
    if (!part) continue;
    if (!code && part.startsWith("[[") && part.endsWith("]]")) {
      out.push({ type: "wikiLink", attrs: { target: part.slice(2, -2) }, marks });
    } else {
      out.push({ type: "text", text: part, marks });
    }
  }
}

function inline(nodes: Md[], source: string, marks: Mark[], out: JSONContent[]): JSONContent[] {
  // Offene HTML-Auszeichnungen; "null" steht für ein Tag, das als Text erhalten bleibt.
  const open: { name: string; mark: Mark | null }[] = [];
  for (const n of nodes) {
    const active = [...marks, ...open.flatMap((o) => (o.mark ? [o.mark] : []))];
    const add = (type: string, attrs?: Record<string, any>) => [...active, { type, attrs }];
    switch (n.type) {
      case "text":
        textNodes(n.value, active, out);
        break;
      case "strong":
        inline(n.children, source, add("bold"), out);
        break;
      case "emphasis":
        inline(n.children, source, add("italic"), out);
        break;
      case "delete":
        inline(n.children, source, add("strike"), out);
        break;
      case "inlineCode":
        textNodes(n.value, add("code"), out);
        break;
      case "link":
        inline(n.children, source, add("link", { href: n.url, title: n.title ?? null }), out);
        break;
      case "image":
        out.push({ type: "image", attrs: { src: n.url, alt: n.alt || null, title: n.title ?? null }, marks: active });
        break;
      case "break":
        out.push({ type: "hardBreak", marks: active });
        break;
      case "html": {
        const tag = n.value.trim().toLowerCase();
        const image = htmlImage(n.value);
        const style = parseTag(n.value);
        const name = tag.match(/^<\/?(span|mark|sup|sub|u)\b/)?.[1];
        if (style?.mark) open.push(style);
        else if (name && !tag.startsWith("</") && !tag.endsWith("/>")) {
          open.push({ name, mark: null });
          out.push({ type: "rawInline", attrs: { value: n.value }, marks: active });
        } else if (name && tag.startsWith("</")) {
          const last = open.map((o) => o.name).lastIndexOf(name);
          const known = last >= 0 && open[last].mark;
          if (last >= 0) open.splice(last, 1);
          if (!known) out.push({ type: "rawInline", attrs: { value: n.value }, marks: active });
        } else if (/^<br\s*\/?>$/.test(tag)) out.push({ type: "hardBreak", marks: active });
        else if (image) out.push({ ...image, marks: active });
        else out.push({ type: "rawInline", attrs: { value: n.value }, marks: active });
        break;
      }
      default:
        out.push({
          type: "rawInline",
          attrs: { value: source.slice(n.position.start.offset, n.position.end.offset) },
          marks: active,
        });
    }
  }
  return out;
}

const para = (nodes: Md[], source: string): JSONContent => ({ type: "paragraph", content: inline(nodes, source, [], []) });

function block(n: Md, source: string): JSONContent {
  switch (n.type) {
    case "paragraph":
      return para(n.children, source);
    case "heading":
      return { type: "heading", attrs: { level: n.depth }, content: inline(n.children, source, [], []) };
    case "blockquote":
      if (!n.children.length) throw new Unsupported();
      return { type: "blockquote", content: n.children.map((c: Md) => block(c, source)) };
    case "thematicBreak":
      return { type: "horizontalRule" };
    case "code":
      if (n.meta) throw new Unsupported();
      return { type: "codeBlock", attrs: { language: n.lang ?? null }, content: n.value ? [{ type: "text", text: n.value }] : [] };
    case "list": {
      const tasks = n.children.filter((c: Md) => typeof c.checked === "boolean").length;
      if (tasks && (tasks !== n.children.length || n.ordered)) throw new Unsupported();
      const content = n.children.map((item: Md) => {
        // Ein leerer Punkt ("- ") bekommt einen leeren Absatz, damit er bearbeitbar bleibt.
        if (item.children.length && item.children[0].type !== "paragraph") throw new Unsupported();
        return {
          type: tasks ? "taskItem" : "listItem",
          attrs: tasks ? { checked: item.checked, spread: !!item.spread } : { spread: !!item.spread },
          content: item.children.length ? item.children.map((c: Md) => block(c, source)) : [{ type: "paragraph" }],
        };
      });
      if (tasks) return { type: "taskList", attrs: { spread: !!n.spread }, content };
      return n.ordered
        ? { type: "orderedList", attrs: { start: n.start ?? 1, spread: !!n.spread }, content }
        : { type: "bulletList", attrs: { spread: !!n.spread }, content };
    }
    case "table": {
      const width = n.children[0].children.length;
      return {
        type: "table",
        content: n.children.map((row: Md, r: number) => {
          if (row.children.length > width) throw new Unsupported();
          return {
            type: "tableRow",
            content: Array.from({ length: width }, (_, c) => ({
              type: r === 0 ? "tableHeader" : "tableCell",
              attrs: { align: n.align?.[c] ?? null },
              content: [para(row.children[c]?.children ?? [], source)],
            })),
          };
        }),
      };
    }
    case "html": {
      if (PAGEBREAK.test(n.value.trim())) return { type: "pageBreak" };
      const image = htmlImage(n.value);
      if (image) return { type: "paragraph", content: [image] };
      throw new Unsupported();
    }
    default:
      throw new Unsupported();
  }
}

// ---------------------------------------------------------------- Editor → Markdown

const ORDER = ["link", ...HTML_MARKS, "bold", "italic", "strike"];

function markKey(m: any) {
  return m.type.name + JSON.stringify(m.attrs);
}

function inlineMd(nodes: PMNode[], inTable: boolean, used: Set<string> = new Set()): Md[] {
  const out: Md[] = [];
  let i = 0;
  while (i < nodes.length) {
    // Die Auszeichnung wählen, die ab hier die längste Strecke umschließt.
    let best: any = null;
    let bestEnd = i;
    for (const m of nodes[i].marks) {
      if (m.type.name === "code" || used.has(markKey(m))) continue;
      let end = i + 1;
      while (end < nodes.length && nodes[end].marks.some((x) => x.eq(m))) end++;
      if (end > bestEnd || (end === bestEnd && best && ORDER.indexOf(m.type.name) < ORDER.indexOf(best.type.name))) {
        best = m;
        bestEnd = end;
      }
    }
    if (best) {
      const group = nodes.slice(i, bestEnd);
      const children = inlineMd(group, inTable, new Set([...used, markKey(best)]));
      const name = best.type.name;
      if (name === "link") out.push({ type: "link", url: best.attrs.href, title: best.attrs.title ?? null, children });
      else if (HTML_MARKS.includes(name))
        out.push({ type: "html", value: openTag(name, best.attrs) }, ...children, { type: "html", value: closeTag(name) });
      else out.push({ type: name === "bold" ? "strong" : name === "italic" ? "emphasis" : "delete", children });
      i = bestEnd;
      continue;
    }
    const n = nodes[i];
    switch (n.type.name) {
      case "text":
        out.push({ type: n.marks.some((m) => m.type.name === "code") ? "inlineCode" : "text", value: n.text });
        break;
      case "hardBreak":
        out.push(inTable ? { type: "html", value: "<br>" } : { type: "break" });
        break;
      case "image": {
        const { src, alt, title, width, align } = n.attrs;
        if (width || align) {
          const extra = (alt ? ` alt="${encodeEntities(alt)}"` : "") + (title ? ` title="${encodeEntities(title)}"` : "");
          const size = (width ? ` width="${width}"` : "") + (align ? ` align="${align}"` : "");
          out.push({ type: "html", value: `<img src="${encodeEntities(src)}"${extra}${size}>` });
        } else out.push({ type: "image", url: src, alt: alt ?? "", title: title ?? null });
        break;
      }
      case "wikiLink":
        out.push({ type: "html", value: `[[${n.attrs.target}]]` });
        break;
      case "rawInline":
        out.push({ type: "html", value: n.attrs.value });
        break;
    }
    i++;
  }
  return out;
}

/** Leerraum am Rand eines Absatzes hat keine Bedeutung und würde sonst als "&#x20;" gespeichert. */
function trimmed(nodes: Md[]): Md[] {
  const edge = (i: number, re: RegExp) => {
    while (nodes.length) {
      const at = i < 0 ? nodes.length - 1 : 0;
      const n = nodes[at];
      if (n.type === "text") n.value = n.value.replace(re, "");
      else if (n.type !== "break") {
        if (n.children) n.children = trimmed(n.children);
        return;
      }
      if (n.type === "text" && n.value) return;
      nodes.splice(at, 1);
    }
  };
  edge(0, /^[ \t\n]+/);
  edge(-1, /[ \t\n]+$/);
  return nodes;
}

const children = (n: PMNode) => {
  const list: PMNode[] = [];
  n.forEach((c) => list.push(c));
  return list;
};

/** Kommentarzeile mit Spaltenbreiten und eingefärbten Zeilen oder "", wenn nichts davon gesetzt ist. */
function tableComment(n: PMNode): string {
  if (n.type.name !== "table") return "";
  const widths = children(n.child(0)).flatMap((c) => Array.from({ length: c.attrs.colspan }, (_, i) => Math.round(c.attrs.colwidth?.[i] ?? 0)));
  const shaded = children(n).flatMap((row, i) => (row.attrs.shade ? [i + 1] : []));
  const parts = [n.attrs.share && `breite: ${n.attrs.share}%`, widths.some((w) => w > 0) && `spalten: ${widths.join(",")}`, shaded.length > 0 && `zeilen: ${shaded.join(",")}`].filter(Boolean);
  return parts.length ? `<!-- ${parts.join("; ")} -->` : "";
}

function withWidths(table: JSONContent, widths: number[]): JSONContent {
  if (table.content![0].content!.length !== widths.length) throw new Unsupported();
  for (const row of table.content!)
    row.content!.forEach((cell, i) => (cell.attrs = { ...cell.attrs, colwidth: widths[i] ? [widths[i]] : null }));
  return table;
}

function withShading(table: JSONContent, rows: number[]): JSONContent {
  if (rows.some((r) => r < 1 || r > table.content!.length)) throw new Unsupported();
  for (const r of rows) table.content![r - 1].attrs = { shade: true };
  return table;
}

const isEmptyTask = (item: PMNode) => item.type.name === "taskItem" && item.childCount === 1 && item.child(0).childCount === 0;

function blockMd(n: PMNode): Md | null {
  switch (n.type.name) {
    case "paragraph":
      {
      const content = trimmed(inlineMd(children(n), false));
      return content.length ? { type: "paragraph", children: content } : null;
    }
    case "heading":
      return { type: "heading", depth: n.attrs.level, children: trimmed(inlineMd(children(n), false)) };
    case "blockquote":
      return { type: "blockquote", children: blocksMd(n) };
    case "horizontalRule":
      return { type: "thematicBreak" };
    case "pageBreak":
      return { type: "html", value: "<!-- pagebreak -->" };
    case "codeBlock":
      return { type: "code", lang: n.attrs.language || null, value: n.textContent };
    case "rawBlock":
      return { type: "html", value: n.textContent };
    case "bulletList":
    case "orderedList":
    case "taskList":
      return {
        type: "list",
        ordered: n.type.name === "orderedList",
        start: n.type.name === "orderedList" ? n.attrs.start : null,
        spread: n.attrs.spread,
        children: children(n).map((item) => ({
          type: "listItem",
          spread: item.attrs.spread,
          // Bei leeren Aufgaben steht das Kästchen als Text in "children" (siehe unten).
          checked: item.type.name === "taskItem" && !isEmptyTask(item) ? item.attrs.checked : null,
          // Eine leere Aufgabe braucht ihr Kästchen als Text, sonst ginge es beim Speichern verloren.
          children:
            isEmptyTask(item)
              ? [{ type: "paragraph", children: [{ type: "html", value: item.attrs.checked ? "[x]" : "[ ]" }] }]
              : blocksMd(item),
        })),
      };
    case "table":
      return {
        type: "table",
        align: children(n.child(0)).map((c) => c.attrs.align),
        children: children(n).map((row) => ({
          type: "tableRow",
          children: children(row).map((cell) => ({
            type: "tableCell",
            // Mehrere Absätze in einer Zelle werden mit <br> verbunden.
            children: children(cell).flatMap((p, i) => [
              ...(i ? [{ type: "html", value: "<br>" }] : []),
              ...inlineMd(children(p), true),
            ]),
          })),
        })),
      };
    default:
      return n.textContent ? { type: "paragraph", children: [{ type: "text", value: n.textContent }] } : null;
  }
}

const blocksMd = (n: PMNode) => children(n).map(blockMd).filter(Boolean);

/** "#wort" am Zeilenanfang ist keine Überschrift. Mit "\\#" würde es nicht mehr als Tag erkannt. */
function plainTags(markdown: string) {
  let code = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^[\s>]*(```|~~~)/.test(line)) code = !code;
      return code ? line : line.replace(/^((?:\s*(?:[-*>]|\d+\.)\s+(?:\[[ x]\]\s+)?)*)\\#(?=[^\s#])/, "$1#");
    })
    .join("\n");
}

/** Kommentarzeile vor dem Block mit dem, was Markdown selbst nicht ausdrücken kann. */
const prefix = (node: PMNode) =>
  node.type.name === "paragraph" || node.type.name === "heading" ? blockComment(node.attrs) : tableComment(node);

const isPrefix = (n: Md) => n.type === "html" && (TABLE.test(n.value.trim()) || !!parseBlockStyle(n.value));

export function serializeBlock(node: PMNode): string {
  if (node.type.name === "rawBlock") return node.textContent;
  const md = blockMd(node);
  if (!md) return "";
  const text = plainTags((printer.stringify({ type: "root", children: [md] } as Root) as string).replace(/\n+$/, ""));
  const before = prefix(node);
  return before ? `${before}\n${text}` : text;
}

// ---------------------------------------------------------------- Vergleich

/** Vereinheitlicht einen Markdown-Baum, damit nur Bedeutungsunterschiede zählen. */
function canon(n: Md): any {
  if (n.type === "html") {
    const image = htmlImage(n.value);
    if (image) return { image: image.attrs };
    const v = n.value.trim();
    if (PAGEBREAK.test(v)) return { pagebreak: true };
    return { html: /^<br\s*\/?>$/i.test(v) ? "<br>" : v };
  }
  const out: any = { type: n.type };
  for (const key of ["value", "url", "title", "alt", "depth", "lang", "meta", "ordered", "start", "checked", "align", "identifier"]) {
    if (n[key] != null && n[key] !== "") out[key] = n[key];
  }
  if (n.children) {
    const runs: any[] = [];
    const walk = (nodes: Md[], outer: string[]) => {
      // HTML-Auszeichnungen zählen wie Fett oder Kursiv, unabhängig von der Reihenfolge.
      const open: { name: string; key: string }[] = [];
      for (const c of nodes) {
        const tag = c.type === "html" ? parseTag(c.value) : null;
        if (tag?.mark) {
          open.push({ name: tag.name, key: openTag(tag.mark.type, tag.mark.attrs ?? {}) });
          continue;
        }
        const closed = tag ? open.map((o) => o.name).lastIndexOf(tag.name) : -1;
        if (closed >= 0) {
          open.splice(closed, 1);
          continue;
        }
        const marks = [...outer, ...open.map((o) => o.key)];
        if (c.type === "strong" || c.type === "emphasis" || c.type === "delete") walk(c.children, [...marks, c.type]);
        else if (c.type === "link") walk(c.children, [...marks, `link ${c.url} ${c.title ?? ""}`]);
        else {
          const item = canon(c);
          const m = [...new Set(marks)].sort().join("|");
          const last = runs[runs.length - 1];
          if (item.type === "text" && last?.type === "text" && last.marks === m) last.value = (last.value ?? "") + (item.value ?? "");
          else runs.push({ ...item, marks: m });
        }
      }
    };
    walk(n.children, []);
    out.children = runs;
  }
  return out;
}

const same = (a: Md[], b: Md[]) => JSON.stringify(a.map(canon)) === JSON.stringify(b.map(canon));

// ---------------------------------------------------------------- Dokument

export interface Context {
  original: string;
  initial: string;
  bom: string;
  crlf: boolean;
  frontmatter: string;
  /** Quelltext und nachfolgender Zwischenraum je Block, in Originalreihenfolge. */
  blocks: { key: string; source: string; gap: string }[];
  tail: string;
}

const raw = (source: string): JSONContent => ({ type: "rawBlock", content: [{ type: "text", text: source }] });

export function loadMarkdown(original: string, schema: Schema): { doc: PMNode; ctx: Context } {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const crlf = original.includes("\r\n");
  const text = original.slice(bom.length).replace(/\r\n?/g, "\n");
  const tree = parse(docParser, text);
  let nodes: RootContent[] = tree.children;
  let frontmatter = "";
  if (nodes[0] && ["yaml", "toml"].includes(nodes[0].type)) {
    const next = nodes[1]?.position!.start.offset ?? text.length;
    frontmatter = text.slice(0, next);
    nodes = nodes.slice(1);
  }
  const content: PMNode[] = [];
  const blocks: Context["blocks"] = [];
  let lead = "";
  // Ein Kommentar (Spaltenbreiten, Ausrichtung) und der folgende Block gehören zusammen.
  const before = new Map<RootContent, { comment: RootContent; apply(json: JSONContent): JSONContent }>();
  nodes = nodes.filter((n, i) => {
    const next = nodes[i + 1];
    if (n.type !== "html" || !next) return true;
    const table = next.type === "table" ? n.value.trim().match(TABLE) : null;
    const style = next.type === "paragraph" || next.type === "heading" ? parseBlockStyle(n.value) : null;
    const numbers = (list?: string) => list?.split(",").map(Number);
    if (table)
      before.set(next, { comment: n, apply: (json) => {
        const widths = numbers(table[2]);
        const shaded = numbers(table[3]);
        const sized = widths ? withWidths(json, widths) : json;
        if (table[1]) sized.attrs = { ...sized.attrs, share: Number(table[1]) };
        return shaded ? withShading(sized, shaded) : sized;
      } });
    if (style) before.set(next, { comment: n, apply: (json) => ({ ...json, attrs: { ...json.attrs, ...style } }) });
    return !table && !style;
  });
  nodes.forEach((n, i) => {
    // Ab Zeilenanfang, damit Einrückungen erhalten bleiben.
    const lineStart = (offset: number) => text.lastIndexOf("\n", offset - 1) + 1;
    const startOf = (x: RootContent) => (before.get(x)?.comment ?? x).position!.start.offset!;
    const extra = before.get(n);
    const start = startOf(n);
    const from = /^[ \t]*$/.test(text.slice(lineStart(start), start)) ? lineStart(start) : start;
    const end = n.position!.end.offset!;
    const next = nodes[i + 1];
    let gapEnd = text.length;
    if (next) {
      const s = startOf(next);
      gapEnd = /^[ \t]*$/.test(text.slice(lineStart(s), s)) ? lineStart(s) : s;
    }
    if (i === 0) lead = text.slice(frontmatter.length, from);
    const source = text.slice(from, end);
    let node: PMNode;
    try {
      const json = block(n, text);
      node = schema.nodeFromJSON(extra ? extra.apply(json) : json);
      node.check();
      const again = parseMarkdown(serializeBlock(node)).children.filter((x) => !isPrefix(x));
      if (!same([n], again)) throw new Unsupported();
    } catch {
      node = schema.nodeFromJSON(raw(source));
    }
    content.push(node);
    blocks.push({ key: JSON.stringify(node.toJSON()), source, gap: text.slice(end, gapEnd) });
  });
  const doc = schema.topNodeType.create(null, content.length ? content : [schema.nodes.paragraph.create()]);
  const tail = blocks.length ? blocks[blocks.length - 1].gap : "\n";
  if (!frontmatter) frontmatter = lead;
  return { doc, ctx: { original, initial: JSON.stringify(doc.toJSON()), bom, crlf, frontmatter, blocks, tail } };
}

export function saveMarkdown(doc: PMNode, ctx: Context): string {
  if (JSON.stringify(doc.toJSON()) === ctx.initial) return ctx.original;
  const byKey = new Map<string, number[]>();
  ctx.blocks.forEach((b, i) => byKey.set(b.key, [...(byKey.get(b.key) ?? []), i]));
  const parts: { text: string; index: number | null }[] = [];
  let previous = -1;
  doc.forEach((node) => {
    const free = byKey.get(JSON.stringify(node.toJSON()));
    if (free?.length) {
      const at = free.findIndex((i) => i > previous);
      const [index] = free.splice(Math.max(at, 0), 1);
      previous = index;
      parts.push({ text: ctx.blocks[index].source, index });
    } else {
      const text = serializeBlock(node);
      if (text) parts.push({ text, index: null });
    }
  });
  let body = "";
  parts.forEach((p, i) => {
    let text = p.text;
    // "---" am Dateianfang würde als Frontmatter gelesen.
    if (i === 0 && !ctx.frontmatter.trim() && text === "---" && p.index === null) text = "***";
    body += text;
    const next = parts[i + 1];
    if (!next) return;
    const original = p.index !== null && next.index === p.index + 1 ? ctx.blocks[p.index].gap : null;
    body += original ?? "\n\n";
  });
  let front = ctx.frontmatter;
  if (front.trim() && !front.endsWith("\n\n") && body) front = front.replace(/\n*$/, "\n\n");
  let out = front + body + (body ? (ctx.tail.includes("\n") ? ctx.tail : "\n") : "");
  if (ctx.crlf) out = out.replace(/\n/g, "\r\n");
  return ctx.bom + out;
}
