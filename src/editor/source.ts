// Markdown-Quelltext mit Syntaxfarben.
import { t } from "../i18n";
import { markdown } from "@codemirror/lang-markdown";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";

export function sourceEditor(parent: HTMLElement, text: string, dark: boolean, changed: (text: string) => void) {
  const view = new EditorView({
    parent,
    doc: text,
    extensions: [
      basicSetup,
      markdown(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": t("Markdown-Quelltext") }),
      ...(dark ? [oneDark] : []),
      EditorView.updateListener.of((u) => u.docChanged && changed(u.state.doc.toString())),
    ],
  });
  view.focus();
  return view;
}
