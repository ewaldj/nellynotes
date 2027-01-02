// Knoten und Attribute, die Markdown abbilden. Ohne DOM-Ansichten, damit Tests sie nutzen können.
import { t } from "../i18n";
import { Extension, InputRule, Node, mergeAttributes, nodePasteRule, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Image from "@tiptap/extension-image";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";
import { cisco } from "./cisco";
import { formatExtensions } from "./format";

export const lowlight = createLowlight(common);
lowlight.register("cisco", cisco);
// Ohne gewählte Sprache ("Plain") wird nichts geraten und nichts eingefärbt.
lowlight.highlightAuto = () => ({ type: "root", children: [] });

/** Markdown, das der Editor nicht darstellen kann: als Text bearbeitbar, bleibt unverändert. */
export const RawBlock = Node.create({
  name: "rawBlock",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML: () => [{ tag: "pre[data-raw]", preserveWhitespace: "full", priority: 100 }],
  renderHTML: () => ["pre", { "data-raw": "", title: t("Markdown (bleibt unverändert erhalten)") }, ["code", 0]],
});

function atom(name: string, attr: string, tag: string, show: (v: string) => string) {
  return Node.create({
    name,
    group: "inline",
    inline: true,
    atom: true,
    addAttributes: () => ({
      [attr]: {
        default: "",
        parseHTML: (el: HTMLElement) => el.getAttribute(tag),
        renderHTML: (a: Record<string, string>) => ({ [tag]: a[attr] }),
      },
    }),
    parseHTML: () => [{ tag: `span[${tag}]` }],
    renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes), show(node.attrs[attr])],
    renderText: ({ node }) => node.attrs[attr],
  });
}

export const RawInline = atom("rawInline", "value", "data-raw-inline", (v) => v);
export const WikiLink = atom("wikiLink", "target", "data-wiki", (v) => v.split("|").pop()!).extend({
  // Auch eingefügter Text "[[Titel]]" wird zum Link (in Codeblöcken nicht).
  addPasteRules() {
    return [nodePasteRule({ find: /\[\[([^[\]\n]+)\]\]/g, type: this.type, getAttributes: (match) => ({ target: match[1] }) })];
  },
  // "[[Titel]]" wird schon beim Tippen zum Link.
  addInputRules() {
    return [
      new InputRule({
        find: /\[\[([^[\]\n]+)\]\]$/,
        handler: ({ state, range, match }) => void state.tr.replaceWith(range.from, range.to, this.type.create({ target: match[1] })),
      }),
    ];
  },
});

export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  parseHTML: () => [{ tag: "div[data-pagebreak]" }],
  renderHTML: () => ["div", { "data-pagebreak": "" }, t("Seitenumbruch")],
});

const MarkdownAttributes = Extension.create({
  name: "markdownAttributes",
  addGlobalAttributes: () => [
    {
      // Breite der Tabelle in Prozent; leer = volle Breite.
      types: ["table"],
      attributes: {
        share: {
          default: null,
          parseHTML: (el) => Number(el.getAttribute("data-share")) || null,
          renderHTML: (a) => (a.share ? { "data-share": a.share } : {}),
        },
      },
    },
    {
      // Eine hervorgehobene Tabellenzeile; gespeichert im Kommentar vor der Tabelle.
      types: ["tableRow"],
      attributes: {
        shade: {
          default: false,
          parseHTML: (el) => el.hasAttribute("data-shade"),
          renderHTML: (a) => (a.shade ? { "data-shade": "" } : {}),
        },
      },
    },
    {
      types: ["bulletList", "orderedList", "taskList", "listItem", "taskItem"],
      attributes: { spread: { default: false, rendered: false } },
    },
    {
      types: ["tableCell", "tableHeader"],
      attributes: {
        align: {
          default: null,
          parseHTML: (el) => el.style.textAlign || null,
          renderHTML: (a) => (a.align ? { style: `text-align:${a.align}` } : {}),
        },
      },
    },
  ],
});

export const SizedImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (el: HTMLElement) => Number(el.getAttribute("width")) || null,
        renderHTML: (a: { width?: number }) => (a.width ? { width: a.width } : {}),
      },
      height: { default: null, rendered: false },
      /** "left" und "right" lassen den Text umfließen, "center" stellt das Bild frei. */
      align: {
        default: null,
        parseHTML: (el: HTMLElement) => (/^(left|right|center)$/.test(el.getAttribute("align") ?? "") ? el.getAttribute("align") : null),
        renderHTML: (a: { align?: string }) => (a.align ? { align: a.align } : {}),
      },
    };
  },
});

export function baseExtensions(override: { image?: Extensions[number]; code?: Extensions[number] } = {}): Extensions {
  return [
    StarterKit.configure({
      codeBlock: false,
      trailingNode: false,
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer", target: null } },
      heading: { levels: [1, 2, 3, 4, 5, 6] },
    }),
    override.code ?? CodeBlockLowlight.configure({ lowlight }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 40 } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    (override.image ?? SizedImage).configure({ inline: true, allowBase64: true }),
    RawBlock,
    RawInline,
    WikiLink,
    PageBreak,
    MarkdownAttributes,
    ...formatExtensions,
  ];
}
