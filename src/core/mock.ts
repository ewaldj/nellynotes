// Nur für die Entwicklung im Browser: hält Notizen im Arbeitsspeicher.
import type { Api, Entry, Meta, TrashItem } from "./api";
import { baseName, dirOf, join, titleOf } from "./paths";

const files = new Map<string, string>([
  ["Willkommen.md", "# Willkommen\n\nDas ist eine **Beispielnotiz** mit #idee.\n\n- [ ] Ausprobieren 📅 2027-01-08\n- [x] Öffnen\n\n| Spalte | Wert |\n| --- | --- |\n| A | 1 |\n| B | 2 |\n\n```js\nconst antwort = 42;\n```\n\n<div>Eigenes HTML bleibt erhalten</div>\n\nSiehe [[Zweite Notiz]].\n"],
  ["Arbeit/Zweite Notiz.md", "Zurück zu [[Willkommen]].\n"],
]);
const blobs = new Map<string, Uint8Array>();
const urls = new Map<string, string>();
const trash: (TrashItem & { content: string })[] = [];
const folders = new Set(["Arbeit"]);
let meta: Meta | null = null;
let clock = Date.now();
const times = new Map<string, number>();

const hash = (s: string) => `${s.length}:${s}`;
const free = (dir: string, stem: string) => {
  let p = join(dir, `${stem}.md`);
  for (let n = 2; files.has(p); n++) p = join(dir, `${stem} ${n}.md`);
  return p;
};
const put = (p: string, c: string) => {
  files.set(p, c);
  times.set(p, ++clock);
};

function entry(path: string, text: string): Entry {
  return {
    path,
    title: titleOf(path),
    modified: times.get(path) ?? clock,
    preview: text.replace(/(?:(?:^|[ \t])#\p{L}[\p{L}\d_/-]*)+[ \t]*$/gmu, "").replace(/<!--[\s\S]*?-->|<\/?(span|mark|sup|sub|u)\b[^>]*>/g, "").replace(/[#*`\->|[\]]/g, "").trim().slice(0, 100),
    tags: [...text.matchAll(/(?:^|\s)#([\p{L}][\p{L}\d_-]*)/gu)].map((m) => m[1]),
    links: [...text.matchAll(/\[\[([^\]|]+)/g)].map((m) => m[1]),
    tasks: text.split("\n").flatMap((l, line) => {
      const m = l.match(/^\s*- \[( |x)\] (.*)/);
      return m ? [{ line, done: m[1] === "x", text: m[2], due: m[2].match(/📅 (\S{10})/)?.[1] ?? null }] : [];
    }),
  };
}

export const mock: Api = {
  openDefault: async () => ({ path: "/Beispiel", locked: !!sessionStorage.getItem("mock-passwort") }),
  chooseVault: async () => null,
  // Nur zum Ausprobieren der Oberfläche: hier wird nichts verschlüsselt.
  isEncrypted: async () => !!sessionStorage.getItem("mock-passwort"),
  unlock: async (password) => {
    if (password !== sessionStorage.getItem("mock-passwort")) throw new Error("Das Passwort ist falsch.");
    return 0;
  },
  lock: async () => {},
  enableEncryption: async (password) => (sessionStorage.setItem("mock-passwort", password), { backup: "/Sicherungen/vorher.zip", files: files.size, other: 0 }),
  disableEncryption: async (password) => {
    if (password !== sessionStorage.getItem("mock-passwort")) throw new Error("Das Passwort ist falsch.");
    sessionStorage.removeItem("mock-passwort");
    return files.size;
  },
  changePassword: async (old, password) => {
    if (old !== sessionStorage.getItem("mock-passwort")) throw new Error("Das Passwort ist falsch.");
    sessionStorage.setItem("mock-passwort", password);
  },
  list: async () => ({ notes: [...files].map(([p, c]) => entry(p, c)).sort((a, b) => b.modified - a.modified), folders: [...folders].sort() }),
  search: async (q, folder = "", skip = []) =>
    [...files].filter(([p, c]) => (!folder || p.startsWith(`${folder}/`)) && !skip.some((s) => p.startsWith(`${s}/`)) && (p + c).toLowerCase().includes(q.toLowerCase())).map(([path, c]) => ({ path, snippet: c.slice(0, 100), score: 1 })),
  read: async (p) => {
    const content = files.get(p);
    if (content === undefined) throw new Error("Nicht gefunden");
    return { content, hash: hash(content) };
  },
  save: async (p, content, base) => {
    const old = files.get(p);
    if (old !== undefined && old !== content && base !== hash(old)) return { status: "conflict", content: old, hash: hash(old) };
    put(p, content);
    return { status: "saved", hash: hash(content) };
  },
  create: async (folder, title, content) => {
    const p = free(folder, title);
    put(p, content);
    return p;
  },
  createFolder: async (parent, name) => {
    folders.add(join(parent, name));
    return join(parent, name);
  },
  moveAttachments: async () => null,
  setAppIcon: async () => {},
  refreshDock: async () => {},
  exportZip: async (_, texts, files) => (sessionStorage.setItem("mock-zip", JSON.stringify({ texts: texts.map((t) => t[0]), files })), true),
  fileSize: async () => 0,
  exportCopy: async () => {},
  relocate: async (path, folder, name) => {
    if (folders.has(path)) {
      const to = join(folder, name);
      const map = (p: string) => (p === path || p.startsWith(path + "/") ? to + p.slice(path.length) : p);
      for (const f of [...folders]) if (map(f) !== f) (folders.delete(f), folders.add(map(f)));
      for (const [p, c] of [...files]) if (map(p) !== p) (files.delete(p), put(map(p), c));
      for (const [p, d] of [...blobs]) if (map(p) !== p) (blobs.delete(p), blobs.set(map(p), d));
      return to;
    }
    const content = files.get(path)!;
    files.delete(path);
    const to = free(folder, name);
    put(to, content);
    return to;
  },
  duplicate: async (p) => {
    const to = free(dirOf(p), `${titleOf(p)} (Kopie)`);
    put(to, files.get(p)!);
    return to;
  },
  trash: async (p) => {
    trash.push({ id: String(++clock), original: p, deleted: Date.now(), content: files.get(p) ?? "" });
    for (const f of [...files.keys()]) if (f.startsWith(p + "/")) files.delete(f);
    files.delete(p);
    folders.delete(p);
  },
  trashList: async () => [...trash].reverse(),
  unusedAttachments: async () => {
    const texts = [...files.values()].map((s) => decodeURI(s));
    const unused = [...blobs.keys()].filter((p) => !texts.some((s) => s.includes(p.slice(p.lastIndexOf("attachments/")))));
    return { files: unused, bytes: unused.reduce((sum, p) => sum + blobs.get(p)!.length, 0) };
  },
  noteSize: async (path) => {
    const text = decodeURI(files.get(path) ?? "");
    const used = [...blobs.keys()].filter((p) => text.includes(p.slice(p.lastIndexOf("attachments/"))));
    return { note: new TextEncoder().encode(files.get(path) ?? "").length, attachments: used.reduce((sum, p) => sum + blobs.get(p)!.length, 0), files: used.length };
  },
  trashUnused: async (list) => {
    for (const p of list) blobs.delete(p);
    if (list.length) trash.push({ id: String(++clock), original: "", deleted: Date.now(), files: list, content: "" });
    return list.length;
  },
  restore: async (id) => {
    const [item] = trash.splice(trash.findIndex((t) => t.id === id), 1);
    if (item.original) put(item.original, item.content);
    return item.original;
  },
  deleteForever: async (id) => void trash.splice(trash.findIndex((t) => t.id === id), 1),
  history: async () => [],
  historyRead: async () => "",
  snapshot: async () => {},
  attach: async (note, name, data) => {
    const rel = `attachments/${titleOf(note)}/${baseName(name)}`;
    blobs.set(join(dirOf(note), rel), data);
    return rel;
  },
  readBytes: async (p) => blobs.get(p) ?? new Uint8Array(),
  openAttachment: async () => "opened",
  saveAttachment: async () => true,
  extractAttachment: async () => true,
  renameAttachment: async (path, name) => {
    const to = join(dirOf(path), name);
    blobs.set(to, blobs.get(path) ?? new Uint8Array());
    blobs.delete(path);
    return to;
  },
  attachmentUsers: async (path) => [...files].filter(([, c]) => c.includes(encodeURI(baseName(path)))).map(([p]) => p),
  openUrl: async () => {},
  getMeta: async () => meta,
  setMeta: async (m) => void (meta = m),
  exportFile: async (name, data) => {
    (window as any).lastExport = { name, data };
    return true;
  },
  chooseExportDir: async (name) => `/Export/${name}`,
  exportInto: async () => {},
  print: async () => window.print(),
    setTheme: async () => {},
    backupDir: async () => "/Sicherungen",
    chooseBackupDir: async () => null,
    restoreBackup: async () => null,
    backup: async (stamp) => `/Sicherungen/Notizen-Sicherung-${stamp}.zip`,
    purgeTrash: async () => 0,
    setHistoryLimit: async () => {},
  assetUrl: (_, p) => {
    const data = blobs.get(p);
    if (data && !urls.has(p)) urls.set(p, URL.createObjectURL(new Blob([data as BlobPart], { type: p.endsWith(".svg") ? "image/svg+xml" : "" })));
    return urls.get(p) ?? p;
  },
  chooseImport: () =>
    new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.onchange = () =>
        resolve([...input.files!].map((f) => ({ name: f.name, read: async () => new Uint8Array(await f.arrayBuffer()), sibling: async () => null })));
      input.click();
    }),
  onChange: () => {},
  clips: async () => [],
  clipRead: async () => new Uint8Array(),
  clipDone: async () => {},
  onClose: () => {},
  setMenuLanguage: async () => {},
  onAbout: () => {},
};
