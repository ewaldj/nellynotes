// Liest HTML, MHTML (OneNote), Word (OneNote) und ENEX (Evernote) in eine gemeinsame Form.
import { t } from "../i18n";
import { decodeText, fromBase64, parseMhtml } from "./mime";
import { md5 } from "./md5";
import type { OneNotePage } from "../core/api";

export interface Resource { name: string; bytes: Uint8Array }

export interface ImportNote {
  title: string;
  body: HTMLElement;
  /** Liefert die Datei zu einem Verweis im HTML, oder null. */
  resolve(ref: string): Promise<Resource | null>;
  /** Anhänge, die im Text nicht vorkommen müssen und trotzdem übernommen werden. */
  extra: Resource[];
  meta: { tags?: string[]; created?: string; source?: string };
  /** Die unveränderte Quelldatei, damit nichts verloren geht. */
  original?: Resource;
  /** Abschnitt in OneNote; bei mehreren wird daraus je ein Unterordner. */
  section?: string;
}

/** Liest eine Datei, die neben der importierten HTML-Datei liegt. */
export type ReadSibling = (relative: string) => Promise<Uint8Array | null>;

export const EXTENSIONS = ["html", "htm", "xhtml", "mht", "mhtml", "enex", "docx", "pdf", "one", "onepkg"];

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp", "application/pdf": "pdf" };
const extensionOf = (mime: string) => EXT[mime] ?? mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") ?? "bin";
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

function dataUri(ref: string, index: number): Resource | null {
  const m = ref.match(/^data:([^;,]*)((?:;[^,]*)?),(.*)$/s);
  if (!m) return null;
  const bytes = m[2].includes("base64") ? fromBase64(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
  return { name: t("Bild {0}.{1}", index, extensionOf(m[1])), bytes };
}

const parseHtml = (html: string) => new DOMParser().parseFromString(html, "text/html");

function page(file: string, html: string, resolve: ImportNote["resolve"], source?: string): ImportNote {
  const doc = parseHtml(html);
  const saved = html.match(/<!--\s*saved from url=\(\d+\)(\S+)\s*-->/i)?.[1];
  const base = doc.querySelector("base[href]")?.getAttribute("href") ?? doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? saved ?? source;
  return {
    title: doc.title.trim() || stem(file),
    body: doc.body,
    resolve,
    extra: [],
    meta: { source: base && /^https?:/i.test(base) ? base : undefined },
  };
}

async function htmlFile(file: string, bytes: Uint8Array, sibling: ReadSibling): Promise<ImportNote[]> {
  let count = 0;
  const note = page(file, decodeText(bytes), async (ref) => {
    if (ref.startsWith("data:")) return dataUri(ref, ++count);
    if (/^[a-z][a-z0-9+.-]+:|^\/\//i.test(ref)) return null;
    let path = ref.split(/[?#]/)[0];
    try {
      path = decodeURIComponent(path);
    } catch {
      // Zeichenfolge war nicht kodiert
    }
    const data = await sibling(path);
    return data ? { name: path.split("/").pop()!, bytes: data } : null;
  });
  note.original = { name: file, bytes };
  return [note];
}

function mhtmlFile(file: string, bytes: Uint8Array): ImportNote[] {
  const parts = parseMhtml(bytes);
  const main = parts.find((p) => p.type === "text/html" || p.type === "application/xhtml+xml");
  if (!main) throw new Error(t("Die Datei enthält keine Webseite."));
  const tail = (s: string) => s.replace(/\\/g, "/").split("/").pop() ?? "";
  let count = 0;
  const note = page(file, decodeText(main.bytes), async (ref) => {
    if (ref.startsWith("data:")) return dataUri(ref, ++count);
    let absolute = ref;
    try {
      absolute = new URL(ref, main.location || undefined).href;
    } catch {
      // kein vollständiger Ort bekannt
    }
    const part = parts.find((p) => p !== main && ((ref.startsWith("cid:") && p.id === ref.slice(4)) || p.location === ref || p.location === absolute))
      ?? parts.find((p) => p !== main && p.location && tail(p.location) === tail(ref));
    if (!part) return null;
    const name = tail(part.location).split("?")[0];
    return { name: /\.\w{2,5}$/.test(name) ? name : t("Bild {0}.{1}", ++count, extensionOf(part.type)), bytes: part.bytes };
  }, /^https?:/i.test(main.location) ? main.location : undefined);
  note.original = { name: file, bytes };
  return [note];
}

async function docxFile(file: string, bytes: Uint8Array): Promise<ImportNote[]> {
  const mammoth: any = (await import("mammoth")).default ?? (await import("mammoth"));
  // Die Browser-Fassung erwartet arrayBuffer, die Node-Fassung (Tests) buffer.
  const { value } = await mammoth.convertToHtml({ arrayBuffer: bytes.slice().buffer, buffer: bytes });
  let count = 0;
  const note = page(file, value, async (ref) => dataUri(ref, ++count));
  note.title = stem(file);
  note.original = { name: file, bytes };
  return [note];
}

async function pdfFile(file: string, bytes: Uint8Array): Promise<ImportNote[]> {
  const [pdfjs, worker, { pdfToBody, readPdf }] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url"), import("./pdf")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const { pages, images } = await readPdf(await task.promise, pdfjs.OPS);
    return [{
      title: stem(file),
      body: pdfToBody(document.implementation.createHTMLDocument(), pages),
      resolve: async (ref) => (images.has(ref) ? { name: `${ref.slice(4).startsWith("seite") ? t("Seite") : t("Bild")} ${ref.slice(4).replace("seite-", "")}.png`, bytes: images.get(ref)! } : null),
      extra: [],
      meta: {},
      original: { name: file, bytes },
    }];
  } catch (e) {
    if ((e as Error).name === "PasswordException") throw new Error(t("Das PDF ist mit einem Kennwort geschützt."));
    throw e;
  } finally {
    await task.destroy();
  }
}

// ---------------------------------------------------------------- Evernote

/** "20240131T120000Z" → "2024-01-31 12:00" */
const enexDate = (s?: string | null) => s?.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d).*$/, "$1-$2-$3 $4:$5");

function enml(content: string): HTMLElement {
  // Der HTML-Parser kennt "<en-media/>" nicht als leeres Element und würde alles Folgende hineinschachteln.
  const doc = parseHtml(content.replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/gi, "").replace(/<(en-media|en-todo|en-crypt)\b([^>]*?)\/>/gi, "<$1$2></$1>"));
  const root = (doc.querySelector("en-note") ?? doc.body) as HTMLElement;

  // Alte Aufgaben: <div><en-todo/>Text</div>, je Zeile ein Block.
  for (const todo of [...root.querySelectorAll("en-todo")]) {
    const line = todo.closest("div, p, li");
    if (!line || line === root || !line.parentElement) {
      todo.replaceWith(todo.getAttribute("checked") === "true" ? "☑ " : "☐ ");
      continue;
    }
    if (line.tagName === "LI") {
      todo.replaceWith(todo.getAttribute("checked") === "true" ? "☑ " : "☐ ");
      continue;
    }
    let list = line.previousElementSibling;
    if (list?.getAttribute("data-type") !== "taskList") {
      list = doc.createElement("ul");
      list.setAttribute("data-type", "taskList");
      line.before(list);
    }
    const item = doc.createElement("li");
    item.setAttribute("data-type", "taskItem");
    item.setAttribute("data-checked", String(todo.getAttribute("checked") === "true"));
    todo.remove();
    const text = doc.createElement("p");
    text.append(...line.childNodes);
    item.append(text);
    list.append(item);
    line.remove();
  }
  // Neue Aufgaben: <ul style="--en-todo:true"><li style="--en-checked:true">
  for (const list of root.querySelectorAll('ul[style*="--en-todo"]')) {
    list.setAttribute("data-type", "taskList");
    for (const item of list.children) {
      item.setAttribute("data-type", "taskItem");
      item.setAttribute("data-checked", String(/--en-checked:\s*true/.test(item.getAttribute("style") ?? "")));
    }
  }
  for (const block of root.querySelectorAll('div[style*="--en-codeblock"], div[style*="-en-codeblock"]')) {
    const pre = doc.createElement("pre");
    pre.textContent = [...block.children].map((c) => c.textContent).join("\n") || block.textContent;
    block.replaceWith(pre);
  }
  for (const secret of root.querySelectorAll("en-crypt")) secret.replaceWith(t("[Verschlüsselter Evernote-Abschnitt – in Evernote entschlüsseln und erneut exportieren]"));
  for (const media of root.querySelectorAll("en-media")) {
    const type = media.getAttribute("type") ?? "";
    const ref = `en:${media.getAttribute("hash")}`;
    const image = type.startsWith("image/");
    const el = doc.createElement(image ? "img" : "a");
    el.setAttribute(image ? "src" : "href", ref);
    const width = media.getAttribute("width");
    if (image && width && /^\d+$/.test(width)) el.setAttribute("width", width);
    media.replaceWith(el);
  }
  return root;
}

function enexFile(bytes: Uint8Array): ImportNote[] {
  const xml = decodeText(bytes, "utf-8");
  // Notiz für Notiz, damit große Exporte nicht als ein riesiger Baum im Speicher liegen.
  const blocks = xml.match(/<note>[\s\S]*?<\/note>/g);
  if (!blocks) throw new Error(t("In der ENEX-Datei wurden keine Notizen gefunden."));
  return blocks.map((block) => {
    const note = new DOMParser().parseFromString(block, "application/xml");
    const value = (selector: string, from: ParentNode = note) => from.querySelector(selector)?.textContent?.trim() ?? "";
    const resources = new Map<string, Resource>();
    [...note.querySelectorAll("note > resource")].forEach((r, i) => {
      const data = fromBase64(value("data", r));
      const name = value("resource-attributes > file-name", r) || t("Anhang {0}.{1}", i + 1, extensionOf(value("mime", r)));
      resources.set(md5(data), { name, bytes: data });
    });
    const body = enml(value("content"));
    const used = new Set([...body.querySelectorAll('[src^="en:"], [href^="en:"]')].map((e) => (e.getAttribute("src") ?? e.getAttribute("href"))!.slice(3)));
    return {
      title: value("note > title") || t("Ohne Titel"),
      body,
      resolve: async (ref: string) => (ref.startsWith("en:") ? resources.get(ref.slice(3)) ?? null : null),
      extra: [...resources].filter(([hash]) => !used.has(hash)).map(([, r]) => r),
      meta: {
        tags: [...note.querySelectorAll("note > tag")].map((t) => t.textContent!.trim()).filter(Boolean),
        created: enexDate(value("note > created")),
        source: value("note-attributes > source-url") || undefined,
      },
    };
  });
}

// ---------------------------------------------------------------- OneNote

export function oneNoteNotes(pages: OneNotePage[]): ImportNote[] {
  if (!pages.length) throw new Error(t("In der OneNote-Datei wurden keine Seiten gefunden."));
  return pages.map((page) => {
    const body = parseHtml(page.html).body;
    if (page.ink) body.append(Object.assign(body.ownerDocument.createElement("p"), { textContent: t("[Handschrift und Zeichnungen wurden nicht übernommen]") }));
    const resources = new Map(page.files.map((f) => [f.id, { name: f.name, bytes: fromBase64(f.data) }]));
    return {
      title: page.title || t("Ohne Titel"),
      body,
      resolve: async (ref: string) => (ref.startsWith("en:") ? resources.get(ref.slice(3)) ?? null : null),
      extra: [],
      meta: { created: page.created },
      section: page.section,
    };
  });
}

/** Ein Ausschnitt aus der Browser-Erweiterung; null, solange die Datei noch geschrieben wird. */
export async function readClip(bytes: Uint8Array): Promise<ImportNote | null> {
  if (!decodeText(bytes).trimEnd().endsWith("</html>")) return null;
  const [note] = await htmlFile("Web-Clip.html", bytes, async () => null);
  // Die Zwischendatei selbst gehört nicht in die Notiz.
  delete note.original;
  return note;
}

export async function readSource(file: string, bytes: Uint8Array, sibling: ReadSibling): Promise<ImportNote[]> {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "enex") return enexFile(bytes);
  if (ext === "mht" || ext === "mhtml") return mhtmlFile(file, bytes);
  if (ext === "docx") return docxFile(file, bytes);
  if (ext === "pdf") return pdfFile(file, bytes);
  if (ext === "html" || ext === "htm" || ext === "xhtml") return htmlFile(file, bytes, sibling);
  throw new Error(t("Dateityp .{0} wird nicht unterstützt.", ext));
}
