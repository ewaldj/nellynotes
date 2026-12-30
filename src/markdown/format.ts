// Gestaltung, die Markdown nicht kennt. Im Text steht sie als schlichtes HTML
// (<span style>, <mark>, <sup>, <sub>, <u>), Ausrichtung und Einzug als unsichtbarer Kommentar davor.
import { Extension, Mark, mergeAttributes } from "@tiptap/core";

const COLOR = /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|[a-z]+)$/i;
const SIZE = /^\d{1,3}(\.\d+)?(px|pt|em|%)$/;
const FAMILY = /^[a-z0-9 ,'-]+$/i;

const PROPERTIES: Record<string, [attr: string, valid: RegExp]> = {
  color: ["color", COLOR],
  "font-size": ["fontSize", SIZE],
  "font-family": ["fontFamily", FAMILY],
};

/** Ohne "#", damit eine Farbe nie als Tag gelesen wird. */
const compact = (color: string) => color.replace(/\s+/g, "");

export type InlineMark = { type: string; attrs?: Record<string, any> };
export type Tag = { name: string; mark: InlineMark | null };

const NAMES: Record<string, string> = { span: "textStyle", mark: "highlight", sup: "superscript", sub: "subscript", u: "underline" };

function declarations(style: string): [string, string][] | null {
  const out: [string, string][] = [];
  for (const part of style.split(";")) {
    if (!part.trim()) continue;
    const colon = part.indexOf(":");
    if (colon < 0) return null;
    out.push([part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim()]);
  }
  return out;
}

/** Erkennt nur Angaben, die sich vollständig abbilden lassen. "mark: null" ist ein schließendes Tag. */
export function parseTag(html: string): Tag | null {
  const close = html.trim().match(/^<\/(span|mark|sup|sub|u)\s*>$/i);
  if (close) return { name: close[1].toLowerCase(), mark: null };
  const open = html.trim().match(/^<(span|mark|sup|sub|u)(?:\s+style\s*=\s*"([^"]*)")?\s*>$/i);
  if (!open) return null;
  const name = open[1].toLowerCase();
  const style = declarations(open[2] ?? "");
  if (!style) return null;
  const attrs: Record<string, string> = {};
  if (name === "span") {
    for (const [property, value] of style) {
      const known = PROPERTIES[property];
      if (!known || !known[1].test(value)) return null;
      attrs[known[0]] = known[0] === "color" ? compact(value) : value;
    }
    if (!Object.keys(attrs).length) return null;
  } else if (name === "mark") {
    for (const [property, value] of style) {
      if ((property !== "background" && property !== "background-color") || !COLOR.test(value)) return null;
      attrs.color = compact(value);
    }
  } else if (style.length) return null;
  return { name, mark: { type: NAMES[name], attrs } };
}

const textCss = (a: Record<string, any>) =>
  Object.entries(PROPERTIES).flatMap(([property, [attr]]) => (a[attr] ? [`${property}:${a[attr]}`] : [])).join(";");

export function openTag(type: string, attrs: Record<string, any>): string {
  if (type === "textStyle") return `<span style="${textCss(attrs)}">`;
  if (type === "highlight") return attrs.color ? `<mark style="background:${attrs.color}">` : "<mark>";
  return type === "superscript" ? "<sup>" : type === "subscript" ? "<sub>" : "<u>";
}

export const closeTag = (type: string) =>
  `</${Object.keys(NAMES).find((name) => NAMES[name] === type)}>`;

export const HTML_MARKS = ["textStyle", "highlight", "superscript", "subscript", "underline"];

// ---------------------------------------------------------------- Ausrichtung und Einzug

export interface BlockStyle { align: string | null; indent: number }
const BLOCK = /^<!--\s*absatz:((?:\s+(?:center|right|justify|einzug=[1-8]))+)\s*-->$/i;

export function parseBlockStyle(html: string): BlockStyle | null {
  const words = html.trim().match(BLOCK)?.[1].trim().toLowerCase().split(/\s+/);
  if (!words) return null;
  const indent = words.find((w) => w.startsWith("einzug="));
  return { align: words.find((w) => !w.startsWith("einzug=")) ?? null, indent: indent ? Number(indent.slice(7)) : 0 };
}

export function blockComment({ align, indent }: Partial<BlockStyle>): string {
  const words = [align, indent ? `einzug=${indent}` : null].filter(Boolean);
  return words.length ? `<!-- absatz: ${words.join(" ")} -->` : "";
}

// ---------------------------------------------------------------- Editor

/** Eingefügte Webseiten sollen ihre Farben nicht mitbringen, deshalb nur eigene Spannen übernehmen. */
const TextStyle = Mark.create({
  name: "textStyle",
  addAttributes: () =>
    Object.fromEntries(Object.values(PROPERTIES).map(([attr]) => [attr, { default: null, rendered: false, parseHTML: (el: HTMLElement) => (el.style as any)[attr] || null }])),
  parseHTML: () => [{ tag: "span[data-stil]" }],
  renderHTML: ({ mark }) => ["span", { "data-stil": "", style: textCss(mark.attrs) }, 0],
});

const Highlight = Mark.create({
  name: "highlight",
  addAttributes: () => ({
    color: {
      default: null,
      parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
      renderHTML: (a: { color?: string }) => (a.color ? { style: `background:${a.color}` } : {}),
    },
  }),
  parseHTML: () => [{ tag: "mark" }],
  renderHTML: ({ HTMLAttributes }) => ["mark", mergeAttributes(HTMLAttributes), 0],
});

const script = (name: string, tag: string, other: string) =>
  Mark.create({ name, excludes: `${name} ${other}`, parseHTML: () => [{ tag }], renderHTML: () => [tag, 0] });

const BlockStyles = Extension.create({
  name: "blockStyles",
  addGlobalAttributes: () => [
    {
      types: ["paragraph", "heading"],
      attributes: {
        align: {
          default: null,
          parseHTML: (el) => el.getAttribute("data-align"),
          renderHTML: (a) => (a.align ? { "data-align": a.align, style: `text-align:${a.align}` } : {}),
        },
        indent: {
          default: 0,
          parseHTML: (el) => Number(el.getAttribute("data-indent")) || 0,
          renderHTML: (a) => (a.indent ? { "data-indent": a.indent, style: `margin-left:${a.indent * 2}em` } : {}),
        },
      },
    },
  ],
});

export const formatExtensions = [TextStyle, Highlight, script("superscript", "sup", "subscript"), script("subscript", "sub", "superscript"), BlockStyles];
