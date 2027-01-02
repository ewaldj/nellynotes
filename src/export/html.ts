// Eigenständige HTML-Datei mit eingebetteten Bildern und Anhängen, ohne Skripte.
import { lang } from "../i18n";
import { DOMSerializer, type Node as PMNode } from "@tiptap/pm/model";
import { isExternal } from "../core/paths";

export type LoadFile = (src: string) => Promise<string | null>;

const CSS = `body{font:16px/1.6 system-ui,sans-serif;max-width:46em;margin:2em auto;padding:0 1em;color:#1c1c1e}
img{max-width:100%}img[align=left]{float:left;max-width:60%;margin:0 1.2em .6em 0}img[align=right]{float:right;max-width:60%;margin:0 0 .6em 1.2em}img[align=center]{display:block;margin:.6em auto}h1,h2,hr,table,pre{clear:both}table{border-collapse:collapse;width:100%;table-layout:auto}td,th{border:1px solid #bbb;padding:4px 8px;vertical-align:top;overflow-wrap:break-word}td a,th a{overflow-wrap:anywhere}th,tr[data-shade]>*{background:#f1f1f3;font-weight:600}table[data-share="25"]{width:calc(25% - 12px)}table[data-share="33"]{width:calc(33% - 12px)}table[data-share="50"]{width:calc(50% - 12px)}table[data-share="66"]{width:calc(66% - 12px)}table[data-share="75"]{width:calc(75% - 12px)}table[data-share]{float:left;clear:none;margin-right:12px}table[data-share]+:not(table[data-share]){clear:both}
pre{background:#f4f4f6;padding:12px;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}code{font-family:ui-monospace,monospace}
blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:1em;color:#555}
ul[data-type=taskList]{list-style:none;padding-left:0}ul[data-type=taskList] li{display:flex;gap:.5em}
mark{background:#ffe864;color:#1d1d1f}div[data-pagebreak]{break-after:page;height:0;overflow:hidden}pre,tr,img{break-inside:avoid}`;

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function fileName(href: string) {
  const last = href.split("/").pop()!;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export async function toHtml(doc: PMNode, title: string, loadImage: LoadFile, loadFile: LoadFile = loadImage): Promise<string> {
  const target = document.implementation.createHTMLDocument(title);
  const body = target.createElement("div");
  body.append(DOMSerializer.fromSchema(doc.type.schema).serializeFragment(doc.content, { document: target }));
  for (const img of body.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    if (!isExternal(src)) {
      const data = await loadImage(src);
      if (data) img.setAttribute("src", data);
    }
  }
  for (const a of body.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href")!;
    if (/^\s*(javascript|data|vbscript|file):/i.test(href)) a.removeAttribute("href");
    // Angehängte Dateien stecken in der HTML-Datei; Verweise auf andere Notizen bleiben Verweise.
    else if (!isExternal(href) && !href.startsWith("#") && !/\.(md|markdown)(#.*)?$/i.test(href)) {
      const data = await loadFile(href);
      if (!data) continue;
      a.setAttribute("href", data);
      a.setAttribute("download", fileName(href));
    }
  }
  return `<!doctype html>\n<html lang="${lang}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>${CSS}</style></head><body>\n${body.innerHTML}\n</body></html>\n`;
}
