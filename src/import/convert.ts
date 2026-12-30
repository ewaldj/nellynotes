// HTML → Markdown über das Schema des Editors; Anhänge werden dabei neben die Notiz gelegt.
import { DOMParser as SchemaParser, type Schema } from "@tiptap/pm/model";
import { encodeLink, isImage } from "../core/paths";
import { serializeBlock } from "../markdown/convert";
import type { ImportNote, Resource } from "./sources";

/** Speichert einen Anhang und liefert den relativen Link. */
export type Attach = (resource: Resource) => Promise<string>;

const DROP = "script, style, noscript, template, iframe, frame, object, embed, applet, svg, canvas, form select, input:not([type=checkbox]), button, link, meta, title, xml, [hidden], [style*='display:none'], [style*='display: none']";
const BLOCKS = "address,article,aside,blockquote,caption,dd,details,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,li,main,nav,ol,p,pre,section,summary,table,tr,ul";

const unwrap = (el: Element) => el.replaceWith(...el.childNodes);

/** Markdown-Tabellen kennen nur eine Zeile je Zelle und keine verbundenen Zellen. */
function tables(body: HTMLElement) {
  const doc = body.ownerDocument;
  // Von innen nach außen, damit verschachtelte Tabellen zuerst verschwinden.
  for (const table of [...body.querySelectorAll("table")].reverse()) {
    const rows = [...table.querySelectorAll("tr")].filter((r) => r.closest("table") === table);
    const cells = rows.map((r) => [...r.children].filter((c) => c.tagName === "TD" || c.tagName === "TH"));
    const columns = Math.max(0, ...cells.map((c) => c.length));
    const layout = columns < 2 || table.getAttribute("role") === "presentation" || !!table.parentElement?.closest("table") || !!table.querySelector("table");
    if (layout) {
      // Gestaltungstabelle: nur den Inhalt behalten.
      const fragment = doc.createDocumentFragment();
      for (const cell of cells.flat()) {
        const block = doc.createElement("div");
        block.append(...cell.childNodes);
        fragment.append(block);
      }
      table.replaceWith(fragment);
      continue;
    }
    for (const row of cells) {
      for (const cell of row) {
        cell.querySelectorAll("li").forEach((li) => li.prepend("• "));
        for (const block of [...cell.querySelectorAll(BLOCKS)].reverse()) {
          if (block.nextSibling && block.tagName !== "UL" && block.tagName !== "OL") block.after(doc.createElement("br"));
          unwrap(block);
        }
        const span = Number(cell.getAttribute("colspan") ?? 1);
        for (let i = 1; i < Math.min(span, 50); i++) cell.after(doc.createElement(cell.tagName));
        cell.removeAttribute("colspan");
        cell.removeAttribute("rowspan");
      }
    }
    const width = Math.max(...rows.map((r) => r.querySelectorAll(":scope > td, :scope > th").length));
    for (const row of rows) while (row.children.length < width) row.append(doc.createElement("td"));
    table.querySelector("caption")?.remove();
  }
}

async function references(note: ImportNote, attach: Attach) {
  const { body } = note;
  const base = note.meta.source;
  const absolute = (ref: string) => {
    try {
      return base ? new URL(ref, base).href : /^[a-z][a-z0-9+.-]+:|^\/\//i.test(ref) ? ref : null;
    } catch {
      return null;
    }
  };
  const stored = new Map<string, string | null>();
  const store = async (ref: string) => {
    if (!stored.has(ref)) {
      const resource = await note.resolve(ref);
      stored.set(ref, resource ? encodeLink(await attach(resource)) : null);
    }
    return stored.get(ref)!;
  };

  for (const img of [...body.querySelectorAll("img")]) {
    const ref = img.getAttribute("src") || img.getAttribute("data-src") || "";
    const local = ref ? await store(ref) : null;
    const remote = local ? null : ref && absolute(ref);
    const width = img.getAttribute("width");
    const float = img.style.float || img.getAttribute("align") || "";
    if (width && !/^\d+$/.test(width)) img.removeAttribute("width");
    // Zählpixel und Abstandhalter sind keine Inhalte.
    if ((width && Number(width) < 3) || (!local && !remote)) {
      img.replaceWith(img.getAttribute("alt") ?? "");
      continue;
    }
    img.setAttribute("src", local ?? remote!.replace(/ /g, "%20"));
    img.removeAttribute("align");
    if (float === "left" || float === "right") img.setAttribute("align", float);
  }

  for (const a of [...body.querySelectorAll("a")]) {
    const ref = a.getAttribute("href") ?? "";
    if (!ref || ref.startsWith("#") || /^\s*(javascript|vbscript|file):/i.test(ref)) {
      unwrap(a);
      continue;
    }
    // Verlinkte Dateien übernehmen; andere Webseiten bleiben Links.
    const isFile = ref.startsWith("en:") || ref.startsWith("data:") || ref.startsWith("cid:") || (!/^[a-z]+:/i.test(ref) && /\.(pdf|docx?|xlsx?|pptx?|zip|csv|txt|png|jpe?g|gif|mp3|mp4)$/i.test(ref));
    const local = isFile ? await store(ref) : null;
    if (local) {
      a.setAttribute("href", local);
      if (!a.textContent!.trim() && !a.querySelector("img")) a.textContent = decodeURIComponent(local.split("/").pop()!);
      continue;
    }
    const remote = absolute(ref);
    if (remote && /^(https?|mailto|tel):/i.test(remote)) a.setAttribute("href", remote);
    else unwrap(a);
  }

  // Anhänge ohne Stelle im Text am Ende auflisten.
  for (const resource of note.extra) {
    const link = encodeLink(await attach(resource));
    const p = body.ownerDocument.createElement("p");
    const el = body.ownerDocument.createElement(isImage(resource.name) ? "img" : "a");
    el.setAttribute(isImage(resource.name) ? "src" : "href", link);
    if (el.tagName === "A") el.textContent = resource.name;
    p.append(el);
    body.append(p);
  }
}

/** Ausgeschriebene Webadressen werden zu Links, sonst stünden sie maskiert ("https\\://") in der Datei. */
function linkify(body: HTMLElement) {
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, 4 /* Textknoten */);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (node.parentElement?.closest("a, pre, code")) continue;
    const parts = node.data.split(/(https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]])/);
    if (parts.length < 2) continue;
    node.replaceWith(...parts.map((part, i) => {
      if (i % 2 === 0) return doc.createTextNode(part);
      const a = doc.createElement("a");
      a.setAttribute("href", part);
      a.textContent = part;
      return a;
    }));
  }
}

const quote = (s: string) => JSON.stringify(s);

export async function toMarkdown(note: ImportNote, schema: Schema, attach: Attach): Promise<string> {
  const { body, meta } = note;
  body.querySelectorAll(DROP).forEach((e) => e.remove());
  // Checkboxen aus Webseiten als Zeichen erhalten.
  body.querySelectorAll("input[type=checkbox]").forEach((e) => e.replaceWith(e.hasAttribute("checked") ? "☑ " : "☐ "));
  tables(body);
  await references(note, attach);
  linkify(body);
  const doc = SchemaParser.fromSchema(schema).parse(body);
  const blocks: string[] = [];
  doc.forEach((node) => {
    const text = serializeBlock(node);
    if (text) blocks.push(text);
  });

  const front: string[] = [];
  if (meta.tags?.length) front.push(`tags: [${meta.tags.map((t) => quote(t.replace(/,/g, " "))).join(", ")}]`);
  if (meta.created) front.push(`erstellt: ${quote(meta.created)}`);
  if (meta.source) front.push(`quelle: ${quote(meta.source)}`);
  let out = front.length ? `---\n${front.join("\n")}\n---\n\n` : "";
  out += blocks.join("\n\n");
  if (note.original) out += `\n\n---\n\nOriginal: [${note.original.name.replace(/[[\]]/g, "")}](${encodeLink(await attach(note.original))})`;
  return out.trim() + "\n";
}
