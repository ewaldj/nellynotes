// WYSIWYG-Editor: TipTap mit eigenen Ansichten für Bilder und Codeblöcke.
import { t } from "../i18n";
import { Editor } from "@tiptap/core";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { Placeholder } from "@tiptap/extensions";
import { EditorState } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { SizedImage, baseExtensions, lowlight } from "../markdown/schema";
import { h, isMac, toast } from "../ui/dom";
import { indentCode, newCodeLine, toggleCodeBlock } from "./codeblock";
import { macKeys } from "./keys";
import { findExtension } from "./find";

export interface EditorHost {
  /** Anzeigbare URL für ein Bildziel aus der Notiz. */
  imageUrl(src: string): string;
  insertFiles(files: File[], pos?: number): void;
  openLink(href: string, modifier: boolean, at: { x: number; y: number }): boolean;
  openWiki(target: string): void;
  changed(): void;
  selection(): void;
}

const Picture = (host: EditorHost) =>
  SizedImage.extend({
    addNodeView() {
      return ({ node, getPos, editor }) => {
        let current = node;
        const img = h("img", { draggable: true });
        const handle = h("span", { class: "resize", title: t("Ziehen, um die Größe zu ändern") });
        const dom = h("span", { class: "picture" }, img, handle);
        const render = () => {
          img.src = host.imageUrl(current.attrs.src);
          img.alt = current.attrs.alt ?? "";
          img.style.width = current.attrs.width ? `${current.attrs.width}px` : "";
          dom.className = `picture ${current.attrs.align ? `align-${current.attrs.align}` : ""}`;
        };
        handle.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          const start = img.getBoundingClientRect().width;
          const x = e.clientX;
          handle.setPointerCapture(e.pointerId);
          const move = (m: PointerEvent) => (img.style.width = `${Math.max(40, Math.round(start + m.clientX - x))}px`);
          const up = () => {
            handle.removeEventListener("pointermove", move);
            const pos = getPos();
            if (pos !== undefined)
              editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, width: Math.round(img.getBoundingClientRect().width) }));
          };
          handle.addEventListener("pointermove", move);
          handle.addEventListener("pointerup", up, { once: true });
        });
        render();
        return {
          dom,
          update: (next: PMNode) => {
            if (next.type !== current.type) return false;
            current = next;
            render();
            return true;
          },
          // Die eigene Ansicht überschreibt sonst die Klasse, mit der die Auswahl markiert wird.
          selectNode: () => dom.classList.add("ProseMirror-selectednode"),
          deselectNode: () => dom.classList.remove("ProseMirror-selectednode"),
          ignoreMutation: () => true,
          stopEvent: (e: Event) => e.target === handle,
        };
      };
    },
  });

const LANGUAGES = ["bash", "c", "cpp", "csharp", "css", "diff", "go", "ini", "java", "javascript", "json", "kotlin", "markdown", "mermaid", "php", "python", "ruby", "rust", "sql", "swift", "typescript", "xml", "yaml"];

const Code = CodeBlockLowlight.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      "Mod-Alt-c": () => toggleCodeBlock(this.editor),
      Tab: () => indentCode(this.editor, false),
      "Shift-Tab": () => indentCode(this.editor, true),
      Enter: () => newCodeLine(this.editor),
    };
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      let current = node;
      const select = h("select", { "aria-label": t("Sprache"), contentEditable: "false" },
        h("option", { value: "" }, "Plain"), h("option", { value: "cisco" }, "Cisco Config"), ...LANGUAGES.map((l) => h("option", { value: l }, l)));
      const show = () => {
        const lang = current.attrs.language ?? "";
        if (lang && ![...select.options].some((o) => o.value === lang)) select.append(h("option", { value: lang }, lang));
        select.value = lang;
      };
      select.addEventListener("change", () => {
        const pos = getPos();
        if (pos !== undefined) editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, language: select.value || null }));
      });
      const copy = h("button", { type: "button", onclick: () => navigator.clipboard.writeText(current.textContent).then(() => toast(t("Code kopiert"))) }, t("Kopieren"));
      const header = h("div", { class: "code-head", contentEditable: "false" }, select, copy);
      const content = h("code");
      const dom = h("div", { class: "code-block" }, header, h("pre", { spellcheck: false }, content));
      show();
      return {
        dom,
        contentDOM: content,
        update: (next: PMNode) => {
          if (next.type !== current.type) return false;
          current = next;
          show();
          return true;
        },
        stopEvent: (e: Event) => header.contains(e.target as Node),
        ignoreMutation: (m) => header.contains(m.target),
      };
    };
  },
}).configure({ lowlight });

export function createEditor(element: HTMLElement, host: EditorHost, editable = true) {
  const editor = new Editor({
    element,
    editable,
    extensions: [
      ...baseExtensions({ image: Picture(host), code: Code }),
      Placeholder.configure({ placeholder: t("Einfach losschreiben …") }),
      findExtension,
      ...(isMac ? [macKeys] : []),
    ],
    editorProps: {
      attributes: { "aria-label": t("Notiztext"), role: "textbox", "aria-multiline": "true" },
      handlePaste: (_, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.length) return false;
        host.insertFiles(files);
        return true;
      },
      handleDrop: (view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (!files.length) return false;
        event.preventDefault();
        host.insertFiles(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        return true;
      },
      handleClick: (_, __, event) => {
        const target = event.target as HTMLElement;
        const wiki = target.closest("[data-wiki]");
        if (wiki) {
          host.openWiki(wiki.getAttribute("data-wiki")!);
          return true;
        }
        const link = target.closest("a");
        return link ? host.openLink(link.getAttribute("href") ?? "", event.metaKey || event.ctrlKey, { x: event.clientX, y: event.clientY }) : false;
      },
    },
    onUpdate: () => host.changed(),
    onSelectionUpdate: () => host.selection(),
  });
  return editor;
}

/** Neues Dokument laden; die Rückgängig-Liste beginnt von vorn. */
export function setDocument(editor: Editor, doc: PMNode) {
  editor.view.updateState(EditorState.create({ doc, plugins: editor.state.plugins }));
}
