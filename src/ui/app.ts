import type { Node as PMNode } from "@tiptap/pm/model";
// Hauptansicht: Navigation, Notizliste, Editor.
import { CellSelection } from "@tiptap/pm/tables";
import { aimAtCell, tableMenu } from "../editor/tablemenu";
import { reorder, sortNotes, type SortMode } from "../core/sort";
import { locale, t, translateError } from "../i18n";
import type { Editor } from "@tiptap/core";
import { api, type Entry, type Hit, type Listing, type Meta, type TrashItem } from "../core/api";
import { wikiLinkTo, baseName, dirOf, encodeLink, isExternal, isImage, join, mimeOf, resolveLink, rewriteLinks, titleOf } from "../core/paths";
import { addTag, removeTag, tagName } from "../core/tags";
import { isArchive, retarget } from "../core/files";
import { createEditor, setDocument, type EditorHost } from "../editor/editor";
import { findBar } from "../editor/find";
import { sourceEditor } from "../editor/source";
import { syncScroll } from "../editor/splitsync";
import { toolbar } from "../editor/toolbar";
import { clearFormat, colorMenu, markerMenu } from "../editor/format";
import { cropDialog, rotateImage } from "../editor/imageedit";
import { NodeSelection } from "@tiptap/pm/state";
import { toHtml } from "../export/html";
import { loadMarkdown, saveMarkdown, type Context } from "../markdown/convert";
import { ask, confirmBox, debounce, dialog, h, keyLabel, menu, menuBelow, toast, type MenuItem } from "./dom";
import { NoteSession } from "./note";
import { palette } from "./palette";
import { chevron, composeIcon, folderIcon } from "./icons";
import { settingsDialog } from "./settings";
import { busy, currentPassword, lockScreen, newPassword, notice, offerEncryption } from "./lock";
import { TEMPLATES } from "./templates";
import { aboutDialog, pawIcon } from "./about";
import { isMac, setIconColor } from "./app-icon";
import { templateDialog, type Template } from "./template-dialog";

declare const __VERSION__: string;

/** Farbmarkierungen für Notizen. Sie stehen in state.json, die Markdown-Dateien bleiben unberührt. */
const COLORS: Record<string, { name: string; value: string }> = {
  red: { name: t("Rot"), value: "#e5484d" },
  orange: { name: t("Orange"), value: "#f08c2e" },
  yellow: { name: t("Gelb"), value: "#e8c11c" },
  green: { name: t("Grün"), value: "#3fa34d" },
  blue: { name: t("Blau"), value: "#3b82f6" },
  purple: { name: t("Violett"), value: "#9b5de5" },
};

type View = { kind: "all" | "root" | "favorites" | "tasks" | "archive" | "trash" } | { kind: "folder"; path: string } | { kind: "tag"; tag: string };
const ARCHIVE = "Archiv";
const TEMPLATE_DIR = "Vorlagen";
const PAGE = 150;

const today = () => new Date().toLocaleDateString("sv-SE");
const when = (ms: number) => {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "2-digit" });
};
const inFolder = (path: string, folder: string) => path === folder || path.startsWith(folder + "/");

export async function startApp(rootElement: HTMLElement) {
  let root = "";
  let encrypted = false;
  /** Erst nach dem Entsperren und Laden. */
  let ready = false;
  let listing: Listing = { notes: [], folders: [] };
  let meta: Meta = { favorites: [], recent: [], colors: {}, mains: [] };
  let view: View = { kind: "all" };
  let hits: Hit[] | null = null;
  let trashed: TrashItem[] = [];
  let limit = PAGE;
  let ctx: Context | null = null;
  /** Gesetzt, solange die Quelltextansicht offen ist. */
  let source: { text: string; push(): void; flush(): void; destroy(): void } | null = null;
  const collapsed = new Set<string>();

  // ---------------------------------------------------------- Gerüst

  const nav = h("nav", { "aria-label": t("Ordner und Ansichten") });
  const search = h("input", { type: "search", class: "search", placeholder: t("Suchen ({0})", keyLabel("Mod+Shift+F")), "aria-label": t("Alle Notizen durchsuchen"), spellcheck: false });
  const listTitle = h("h2", { class: "list-title" });
  const list = h("div", { class: "list", role: "listbox", "aria-label": t("Notizen") });
  const selectionBar = h("div", { class: "selection-bar", hidden: true });
  const title = h("input", { class: "title", "aria-label": t("Titel der Notiz"), spellcheck: true });
  const star = h("button", { title: t("Favorit"), "aria-label": t("Favorit") });
  const sourceButton = h("button", { title: t("Markdown-Quelltext ({0})", keyLabel("Mod+/")), "aria-label": t("Markdown-Quelltext") }, "</>");
  const more = h("button", { title: t("Weitere Aktionen"), "aria-label": t("Weitere Aktionen") }, "⋯");
  const conflictBar = h("div", { class: "conflict", role: "alert", hidden: true });
  const page = h("div", { class: "page" });
  const sourcePane = h("div", { class: "source", hidden: true });
  const backlinks = h("div", { class: "backlinks" });
  const status = h("span", { role: "status" });
  const words = h("span");
  const weight = h("span", { class: "weight" });
  const files = h("input", { type: "file", multiple: true, hidden: true });

  const host: EditorHost = {
    imageUrl(src) {
      if (src.startsWith("data:")) return src;
      if (isExternal(src)) return src;
      const path = resolveLink(dirOf(session.path ?? ""), src);
      return path === null ? "" : api.assetUrl(root, path, encrypted);
    },
    insertFiles,
    openLink,
    openWiki,
    changed: () => {
      source?.push();
      edited();
      tools.update();
    },
    selection: () => tools.update(),
  };

  const editorElement = h("div", { class: "editor" });
  const editor: Editor = createEditor(editorElement, host);
  const tools = toolbar(editor, () => files.click(), (action) => editImage(action));
  const find = findBar(editor);

  const session = new NoteSession(() => api, {
    markdown: () => (source ? source.text : saveMarkdown(editor.state.doc, ctx!)),
    show(content) {
      const loaded = loadMarkdown(content, editor.schema);
      ctx = loaded.ctx;
      setDocument(editor, loaded.doc);
      if (source) openSource(content);
      tools.update();
      refreshWords();
    },
    status: (text) => (status.textContent = text),
    conflict(state) {
      conflictBar.hidden = !state;
      if (!state) return;
      conflictBar.replaceChildren(
        h("span", {}, state.external === null ? t("Diese Notiz wurde außerhalb gelöscht oder verschoben.") : t("Diese Notiz wurde außerhalb geändert.")),
        h("button", { onclick: () => resolve("mine") }, t("Meine Fassung behalten")),
        h("button", { onclick: () => resolve("theirs") }, state.external === null ? t("Schließen") : t("Externe laden")),
        state.external === null ? "" : h("button", { onclick: () => resolve("both") }, t("Beide behalten")));
    },
  });

  const persist = () => void session.save().then(refresh).catch(report);
  const autosave = debounce(persist, 700);
  let deadline = 0;
  // Auch bei pausenlosem Tippen spätestens nach drei Sekunden speichern.
  function edited() {
    session.changed();
    autosave();
    deadline ||= window.setTimeout(() => ((deadline = 0), persist()), 3000);
    refreshWords();
  }
  const report = (e: unknown) => toast(String(e instanceof Error ? e.message : e));
  const attempt = (job: () => Promise<unknown>) => job().catch(report);
  const resolve = (choice: "mine" | "theirs" | "both") => attempt(async () => (await session.resolve(choice), await refresh()));

  const empty = h("div", { class: "empty" },
    h("p", {}, t("Keine Notiz geöffnet")),
    h("button", { class: "primary", onclick: () => newNote() }, t("Neue Notiz ({0})", keyLabel("Mod+N"))));
  const noteMarks = h("div", { class: "note-marks" });
  const crumbs = h("div", { class: "crumbs", role: "navigation", "aria-label": t("Ordner der Notiz") });
  const content = h("div", { class: "content" },
    noteMarks,
    crumbs,
    h("header", {}, title, star, sourceButton, more),
    tools.element, find.element, conflictBar,
    h("div", { class: "scroll" }, page, sourcePane),
    backlinks,
    h("footer", {}, status, h("span", { class: "grow" }), words, weight));
  page.append(editorElement);
  const main = h("main", {}, empty, content);

  const settingsButton = h("button", { class: "vault", title: t("Einstellungen ({0})", keyLabel("Mod+,")) }, t("⚙ Einstellungen"));
  const sidebar = h("aside", { class: "sidebar" },
    h("div", { class: "new-row" },
      h("button", { class: "compose", title: t("Neue Notiz ({0})", keyLabel("Mod+N")), "aria-label": t("Neue Notiz"), onclick: () => newNote() }, composeIcon()),
      h("button", { class: "more-new", title: t("Vorlagen und Import"), "aria-label": t("Vorlagen und Import"), onclick: (e: Event) => templateMenu(e.currentTarget as Element) }, chevron(false))),
    nav, settingsButton, h("button", { class: "version", title: t("Über {0}", "NellyNotes"), onclick: () => aboutDialog() }, pawIcon(), `NellyNotes ${__VERSION__}`));
  /** Ist ein Ordner gewählt, lässt sich die Suche darauf beschränken. */
  const scopeBox = h("input", { type: "checkbox" });
  const scopeLabel = h("span", {});
  const scope = h("label", { class: "search-scope", hidden: true }, scopeBox, scopeLabel);
  const listFoot = h("div", { class: "list-foot" },
    h("button", { type: "button", title: t("Neue Notiz ({0})", keyLabel("Mod+N")), onclick: () => newNote() }, `+ ${t("Neue Notiz")}`));
  const column = h("section", { class: "column" }, search, scope, listTitle, selectionBar, list, listFoot);
  // Griffe zum Ändern der Breiten: ziehen, Pfeiltasten oder Doppelklick für die Voreinstellung.
  const makeSplitter = (label: string) =>
    h("div", { class: "splitter", role: "separator", tabIndex: 0, "aria-orientation": "vertical", "aria-label": label, title: t("Ziehen: Breite ändern · Doppelklick: zurücksetzen") });
  const sidebarSplitter = makeSplitter(t("Breite der linken Leiste"));
  const splitter = makeSplitter(t("Breite der Notizliste"));
  rootElement.append(sidebar, sidebarSplitter, column, splitter, main, files);

  // ---------------------------------------------------------- Daten

  const scopable = () => view.kind === "folder" || view.kind === "root" || view.kind === "archive";
  function find_(query: string) {
    if (!scopeBox.checked || !scopable()) return api.search(query);
    if (view.kind === "folder") return api.search(query, view.path);
    if (view.kind === "archive") return api.search(query, ARCHIVE);
    return api.search(query, "", [ARCHIVE, ...meta.mains]);
  }
  const runSearch = () => attempt(async () => {
    const query = search.value.trim();
    const result = query ? await find_(query) : null;
    if (query !== search.value.trim()) return;
    hits = result;
    limit = PAGE;
    renderList();
  });
  scopeBox.checked = localStorage.getItem("search-in-folder") === "1";
  scopeBox.onchange = () => {
    localStorage.setItem("search-in-folder", scopeBox.checked ? "1" : "0");
    void runSearch();
    search.focus();
  };

  async function refresh() {
    listing = await api.list();
    if (view.kind === "trash") trashed = await api.trashList();
    if (search.value.trim()) hits = await find_(search.value.trim());
    render();
    refreshSize();
  }

  const saveMeta = () => {
    meta.collapsed = [...collapsed];
    return api.setMeta(meta).catch(report);
  };
  const rootName = () => meta.rootName || t("Hauptordner");
  const rootShown = () => !meta.rootGone || listing.notes.some((n) => !dirOf(n.path));
  /** Was zum Hauptordner gehört: seine Notizen und die Ordner darunter. */
  const belowRoot = (path: string) => !inFolder(path, ARCHIVE) && !meta.mains.includes(path.split("/")[0]);
  const entry = (path: string | null) => listing.notes.find((n) => n.path === path);
  const archived = (n: Entry) => inFolder(n.path, ARCHIVE);

  /** Der gewählte Ordner zuerst, danach seine Unterordner in der Reihenfolge des Baums. */
  function folderGroups(): string[] {
    if (view.kind !== "root" && view.kind !== "folder") return [];
    const own = view.kind === "folder" ? view.path : "";
    const below = listing.folders.filter((f) =>
      own ? inFolder(f, own) && f !== own : !inFolder(f, ARCHIVE) && !meta.mains.includes(f.split("/")[0]));
    return [own, ...below.sort((a, b) => a.localeCompare(b, locale))];
  }

  function visible(): Entry[] {
    if (hits) {
      const byPath = new Map(listing.notes.map((n) => [n.path, n]));
      return hits.flatMap((hit) => (byPath.has(hit.path) ? [{ ...byPath.get(hit.path)!, preview: hit.snippet }] : []));
    }
    const all = listing.notes;
    const sorted = (l: Entry[]) => [...l].sort((a, b) =>
      settings.sort === "name" ? a.title.localeCompare(b.title, locale, { numeric: true }) : b.modified - a.modified);
    switch (view.kind) {
      case "favorites":
        return listed("/favorites");
      case "archive":
        return sorted(all.filter(archived));
      case "root":
      case "folder":
        return folderGroups().flatMap(listed);
      case "tag": {
        const tag = view.tag.toLowerCase();
        return sorted(all.filter((n) => n.tags.some((t) => t.toLowerCase() === tag)));
      }
      default:
        return listed("/all");
    }
  }

  // ---------------------------------------------------------- Sortierung je Ordner

  // Sortiert wird je Liste: ein Ordner (sein Pfad), „Alle Notizen“ oder „Favoriten“. Ordnerpfade beginnen nie mit "/".
  const keyOf = (path: string) => (view.kind === "all" ? "/all" : view.kind === "favorites" ? "/favorites" : dirOf(path));
  const sortable = () => !hits && ["all", "favorites", "folder", "root"].includes(view.kind);
  const sortMode = (key: string): SortMode => meta.sort?.[key] ?? (key === "/all" ? "used" : settings.sort === "name" ? "asc" : "date");
  const SORTS: [SortMode, string][] = [["manual", t("Eigene Reihenfolge")], ["asc", t("Name (A–Z)")], ["desc", t("Name (Z–A)")], ["date", t("Zuletzt geändert")], ["used", t("Zuletzt verwendet")]];
  const members = (key: string) => listing.notes.filter((n) =>
    key === "/all" ? !archived(n) : key === "/favorites" ? meta.favorites.includes(n.path) : dirOf(n.path) === key);
  /** Die Notizen einer Liste in ihrer Reihenfolge. */
  const listed = (key: string) => {
    const mode = sortMode(key);
    // „Alle Notizen“ nach Verwendung ist ein reiner Verlauf; Favoriten werden dort nicht vorgezogen.
    const pinned = key === "/all" && mode === "used" ? [] : meta.favorites;
    return sortNotes(members(key), mode, meta.order?.[key] ?? [], pinned, locale, meta.recent);
  };
  const orderOf = (key: string) => listed(key).map((n) => n.path);

  async function setSort(folder: string, mode: SortMode, order?: string[]) {
    // Wer auf eigene Reihenfolge wechselt, beginnt mit der gerade sichtbaren.
    if (mode === "manual") meta.order = { ...meta.order, [folder]: order ?? (sortMode(folder) === "manual" ? orderOf(folder) : meta.order?.[folder] ?? orderOf(folder)) };
    meta.sort = { ...meta.sort, [folder]: mode };
    renderList();
    await saveMeta();
  }

  const sortMenu = (folder: string): MenuItem[] => [
    { label: t("Sortierung"), caption: true },
    ...SORTS.map(([mode, label]) => ({ label: `${sortMode(folder) === mode ? "✓" : "\u2003"} ${label}`, run: () => attempt(() => setSort(folder, mode)) })),
  ];

  /** Die gerade gezogenen Notizen; "dragover" darf die Daten selbst nicht lesen. */
  let dragged: string[] = [];

  /** Ziehen innerhalb eines Ordners legt die Reihenfolge von Hand fest. */
  function reorderTarget(el: HTMLElement, path: string) {
    const key = keyOf(path);
    const accepts = () => sortable() && dragged.length > 0 && !dragged.includes(path) && dragged.every((p) => keyOf(p) === key);
    const below = (e: DragEvent) => e.clientY > el.getBoundingClientRect().top + el.offsetHeight / 2;
    const unmark = () => el.classList.remove("drop-before", "drop-after");
    el.addEventListener("dragover", (e) => {
      if (!accepts()) return;
      e.preventDefault();
      unmark();
      el.classList.add(below(e) ? "drop-after" : "drop-before");
    });
    el.addEventListener("dragleave", unmark);
    el.addEventListener("drop", (e) => {
      unmark();
      if (!accepts()) return;
      e.preventDefault();
      attempt(() => setSort(key, "manual", reorder(orderOf(key), dragged, path, below(e))));
    });
  }

  // ---------------------------------------------------------- Anzeige

  function setView(next: View) {
    view = next;
    search.value = "";
    hits = null;
    limit = PAGE;
    list.scrollTop = 0;
    selected.clear();
    attempt(refresh);
  }

  function navItem(label: string, target: View, depth = 0, extra: Partial<{ twisty: HTMLElement; drop: string; context: () => MenuItem[] }> = {}) {
    const active = JSON.stringify(view) === JSON.stringify(target);
    const el = h("button", { class: "nav-item" + (active ? " active" : ""), "aria-current": active ? "true" : null, onclick: () => setView(target) }, extra.twisty, label);
    el.style.marginLeft = `${depth * 16}px`;
    if (extra.context) el.addEventListener("contextmenu", (e) => (e.preventDefault(), menu(e.clientX, e.clientY, extra.context!())));
    if (extra.drop !== undefined) {
      const folder = extra.drop;
      const accepts = (e: DragEvent) => e.dataTransfer?.types.some((t) => t === "text/x-note" || t === "text/x-folder");
      el.addEventListener("dragover", (e) => accepts(e) && (e.preventDefault(), el.classList.add("drop")));
      el.addEventListener("dragleave", () => el.classList.remove("drop"));
      el.addEventListener("drop", (e) => {
        e.preventDefault();
        el.classList.remove("drop");
        const note = e.dataTransfer?.getData("text/x-note");
        const dragged = e.dataTransfer?.getData("text/x-folder");
        if (note?.includes("\n")) attempt(() => moveMany(note.split("\n"), folder));
        else if (note) attempt(() => moveNote(note, folder));
        else if (dragged) attempt(async () => void (await moveFolder(dragged, folder)));
      });
    }
    return el;
  }

  // Ein Ordner, der auf die Überschrift „Hauptordner“ oder eine freie Stelle gezogen wird, kommt nach ganz oben.
  const rootTarget = (e: DragEvent) =>
    !e.defaultPrevented && !!e.dataTransfer?.types.includes("text/x-folder") && (e.target === nav || !!(e.target as Element).closest?.(".folder-head, .nav-space"));
  nav.addEventListener("dragover", (e) => rootTarget(e) && e.preventDefault());
  nav.addEventListener("drop", (e) => {
    nav.classList.remove("moving");
    if (!rootTarget(e)) return;
    e.preventDefault();
    const dragged = e.dataTransfer!.getData("text/x-folder");
    attempt(async () => void (await moveFolder(dragged, "")));
  });

  // Zugeklappt, bis man sie öffnet; die Wahl bleibt erhalten.
  let tagsOpen = !!localStorage.getItem("tags-offen");

  let rootOpen = !localStorage.getItem("ordner-zu");

  /** Mit Unterordnern steht die Summe samt diesen in Klammern davor. */
  const count = (own: number, total?: number) => h("span", { class: "nav-count" }, total === undefined ? String(own) : `(${total}) ${own}`);

  function renderNav() {
    nav.classList.remove("moving");
    const folders = listing.folders.filter((f) => !inFolder(f, ARCHIVE));
    const isMain = (f: string) => !rootShown() || meta.mains.includes(f.split("/")[0]);
    const rows = folders
      .filter((f) => !f.split("/").slice(0, -1).some((_, i, parts) => collapsed.has(parts.slice(0, i + 1).join("/"))))
      .map((f) => {
        const hasChildren = folders.some((x) => dirOf(x) === f);
        const twisty = h("span", {
          class: "twisty",
          onclick: (e: Event) => {
            e.stopPropagation();
            collapsed.has(f) ? collapsed.delete(f) : collapsed.add(f);
            renderNav();
            void saveMeta();
          },
        }, hasChildren ? chevron(!collapsed.has(f)) : "");
        // Oberste Ordner stehen auf derselben Ebene wie der Hauptordner.
        // Ordner unter dem Hauptordner sind eine Ebene eingerückt, Ordner daneben nicht.
        const el = navItem(baseName(f), { kind: "folder", path: f }, f.split("/").length - (isMain(f) ? 1 : 0), { twisty, drop: f, context: () => folderMenu(f) });
        twisty.after(folderIcon(COLORS[meta.colors[f]]));
        el.classList.add("folder-item");
        el.lastChild!.replaceWith(h("span", { class: "label" }, baseName(f)), count(listing.notes.filter((n) => dirOf(n.path) === f).length, hasChildren ? listing.notes.filter((n) => inFolder(n.path, f)).length : undefined));
        if (meta.mains.includes(f)) el.classList.add("main-folder");
        el.draggable = true;
        el.addEventListener("dragstart", (e) => {
          e.dataTransfer!.setData("text/x-folder", f);
          // Erst nach dem Start: Änderungen während "dragstart" können den Ziehvorgang abbrechen.
          if (dirOf(f)) setTimeout(() => nav.classList.add("moving"));
        });
        el.addEventListener("dragend", () => nav.classList.remove("moving"));
        return { main: isMain(f), el };
      });
    const below = rows.filter((r) => !r.main).map((r) => r.el);
    const beside = rows.filter((r) => r.main).map((r) => r.el);
    const tags = [...new Map(listing.notes.flatMap((n) => n.tags).map((t) => [t.toLowerCase(), t])).values()].sort((a, b) => a.localeCompare(b, locale));
    const open = listing.notes.filter((n) => !archived(n)).flatMap((n) => n.tasks).filter((t) => !t.done);
    const overdue = open.filter((t) => t.due && t.due <= today()).length;
    const allNotes = navItem(t("Alle Notizen"), { kind: "all" }, 0, { drop: "" });
    allNotes.classList.add("all-notes");
    allNotes.append(count(listing.notes.filter((n) => !archived(n)).length));
    // Ausgeblendete Einträge sind "false" und werden vor dem Einsetzen entfernt.
    nav.replaceChildren(...[
      allNotes,
      !settings.hidden.includes("favorites") && navItem(t("★ Favoriten"), { kind: "favorites" }),
      !settings.hidden.includes("tasks") && navItem(t("Aufgaben{0}", overdue ? t(" ({0} fällig)", overdue) : ""), { kind: "tasks" }),
      ...(rootShown() ? [rootHead()] : [
        h("div", { class: "nav-head" }, h("span", {}, t("Ordner")),
          h("button", { class: "add", title: t("Neuer Ordner"), "aria-label": t("Neuer Ordner"), onclick: () => newFolder("") }, "+")),
        ...(folders.length ? [] : [h("button", { class: "nav-item", onclick: () => newFolder("") }, t("Ordner anlegen …"))]),
      ]),
      ...(rootOpen || !rootShown() ? below : []),
      ...beside,
      ...(tags.length && !settings.hidden.includes("tags")
        ? [
            h("button", {
              class: "nav-head toggle", "aria-expanded": String(tagsOpen),
              onclick: () => {
                tagsOpen = !tagsOpen;
                localStorage.setItem("tags-offen", tagsOpen ? "1" : "");
                renderNav();
              },
            }, h("span", {}, `${tagsOpen ? "▾" : "▸"} Tags`), h("span", {}, String(tags.length))),
            ...(tagsOpen
              ? tags.map((tag) => {
                  // Gleiche Auswahl wie in der Liste, die der Klick öffnet.
                  const count = listing.notes.filter((n) => n.tags.some((t) => t.toLowerCase() === tag.toLowerCase())).length;
                  const el = navItem(`# ${tag}`, { kind: "tag", tag });
                  el.classList.add("tag-item");
                  el.title = `${count} ${count === 1 ? t("Notiz") : t("Notizen")}`;
                  el.append(h("span", { class: "tag-count" }, String(count)));
                  return el;
                })
              : []),
          ]
        : []),
      h("div", { class: "nav-space" }),
      navItem(t("Archiv"), { kind: "archive" }, 0, { drop: ARCHIVE }),
      navItem(t("Papierkorb"), { kind: "trash" }),
      h("button", { class: "nav-item", onclick: importFiles }, t("⇩ Importieren …")),
    ].filter((node) => node !== false));
  }

  function rootHead() {
    const label = h("span", { class: "label" }, rootName());
    label.dataset.name = t("Hierher: {0}", rootName());
    return h("div", { class: "folder-head" + (view.kind === "root" ? " active" : "") },
      h("button", {
        class: "twisty", "aria-label": rootOpen ? t("Ordner zuklappen") : t("Ordner aufklappen"), "aria-expanded": String(rootOpen),
        onclick: () => {
          rootOpen = !rootOpen;
          localStorage.setItem("ordner-zu", rootOpen ? "" : "1");
          renderNav();
        },
      }, chevron(rootOpen)),
      h("button", { class: "nav-title", title: t("Notizen in „{0}“ anzeigen", rootName()), onclick: () => setView({ kind: "root" }), oncontextmenu: (e: MouseEvent) => (e.preventDefault(), menu(e.clientX, e.clientY, rootMenu())) },
        folderIcon(COLORS[meta.colors[""]]), label, count(listing.notes.filter((n) => !dirOf(n.path)).length,
          listing.folders.some(belowRoot) ? listing.notes.filter((n) => belowRoot(n.path)).length : undefined)),
      h("button", {
        class: "add", title: t("Neuer Ordner"), "aria-label": t("Neuer Ordner"),
        onclick: (e: Event) => menuBelow(e.currentTarget as Element, [
          { label: t("Neuer Ordner neben „{0}“", rootName()), run: newMainFolder },
          { label: t("Neuer Ordner in „{0}“", rootName()), run: () => ((rootOpen = true), newFolder("")) },
        ]),
      }, "+"));
  }

  const rootMenu = (): MenuItem[] => [
    colorSwatches([""]),
    { label: t("Neuer Unterordner"), run: () => ((rootOpen = true), newFolder("")) },
    {
      label: t("Umbenennen"), run: async () => {
        const name = await ask(t("Ordner umbenennen"), rootName(), t("Umbenennen"));
        if (!name) return;
        meta.rootName = name;
        await saveMeta();
        render();
      },
    },
    ...(["pdf", "html", "md"] as const).map((format) => ({
      label: t("Alle Notizen als {0} exportieren", format === "md" ? "Markdown" : format.toUpperCase()),
      run: () => {
        const notes = listing.notes.filter((n) => belowRoot(n.path));
        return notes.length ? exportNotes(notes, format) : toast(t("Der Ordner enthält keine Notizen."));
      },
    })),
    { label: t("Ordner als ZIP exportieren"), run: () => exportZip(listing.notes.filter((n) => belowRoot(n.path)).map((n) => n.path), t("Notizen"), "") },
    { label: t("In den Papierkorb"), danger: true, run: deleteRoot },
  ];

  /** Legt den Inhalt des Hauptordners in den Papierkorb. Vorlagen bleiben erhalten. */
  async function deleteRoot() {
    await attempt(async () => {
      const folders = listing.folders.filter((f) => !dirOf(f) && belowRoot(f) && f !== TEMPLATE_DIR);
      const loose = listing.notes.filter((n) => !dirOf(n.path)).map((n) => n.path);
      const items = [...folders, ...loose];
      const inside = (path: string) => items.some((item) => inFolder(path, item));
      const total = listing.notes.filter((n) => inside(n.path)).length;
      if (items.length && !(await confirmBox(t("„{0}“ löschen?", rootName()), t("{0} Notiz(en) und {1} Unterordner kommen in den Papierkorb.", total, folders.length), t("In den Papierkorb")))) return;
      autosave.cancel();
      await session.flush();
      if (session.path && inside(session.path)) await session.forget();
      for (const item of items) await api.trash(item);
      meta.favorites = meta.favorites.filter((p) => !inside(p));
      meta.recent = meta.recent.filter((p) => !inside(p));
      meta.colors = Object.fromEntries(Object.entries(meta.colors).filter(([p]) => p && !inside(p)));
      meta.rootGone = true;
      delete meta.rootName;
      if (meta.newFolder === "") meta.newFolder = null;
      await saveMeta();
      setView({ kind: "all" });
      await refresh();
    });
  }

  const trashName = (item: TrashItem) => (item.original ? titleOf(item.original) : t("Aufgeräumte Anhänge: {0}", item.files?.length ?? 0));

  /** Mit ⌘/Strg oder Umschalt markierte Notizen. */
  const selected = new Set<string>();
  let anchor: string | null = null;

  function select(path: string, e: MouseEvent) {
    const shown = visible().slice(0, limit).map((n) => n.path);
    // Wie im Finder zählt die geöffnete Notiz beim ersten ⌘-Klick mit.
    if (!selected.size && session.path && shown.includes(session.path) && !e.shiftKey) selected.add(session.path);
    if (e.shiftKey) {
      const from = shown.indexOf(anchor ?? session.path ?? path);
      const to = shown.indexOf(path);
      selected.clear();
      for (const p of shown.slice(Math.min(Math.max(from, 0), to), Math.max(from, to) + 1)) selected.add(p);
    } else {
      selected.has(path) ? selected.delete(path) : selected.add(path);
      anchor = path;
    }
    renderList();
  }

  /** Das bewegliche Ende beim Blättern mit den Pfeiltasten. */
  let lead: string | null = null;

  const focusNote = (path: string) => {
    const el = list.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };

  /** Pfeiltasten: öffnet die nächste Notiz; mit Umschalt wird die Auswahl erweitert. */
  async function step(by: number, extend: boolean) {
    const shown = [...list.querySelectorAll<HTMLElement>("[role=option][data-path]")].map((el) => el.dataset.path!);
    const from = shown.indexOf((selected.size ? lead : session.path) ?? "");
    const next = shown[from < 0 ? 0 : Math.min(Math.max(from + by, 0), shown.length - 1)];
    if (next === undefined) return;
    lead = next;
    if (extend) {
      anchor ??= session.path ?? next;
      const start = Math.max(shown.indexOf(anchor), 0);
      const end = shown.indexOf(next);
      selected.clear();
      for (const p of shown.slice(Math.min(start, end), Math.max(start, end) + 1)) selected.add(p);
      renderList();
    } else {
      anchor = next;
      if (selected.size) clearSelection();
      anchor = next;
      // Sonst rückt die Notiz beim Blättern nach oben, und die Pfeiltaste springt zurück.
      const reorders = sortable() && sortMode(keyOf(next)) === "used";
      await openNote(next, !reorders);
    }
    focusNote(next);
  }

  function clearSelection() {
    selected.clear();
    anchor = null;
    renderList();
  }

  function selectionChanged() {
    for (const p of selected) if (!entry(p)) selected.delete(p);
    selectionBar.hidden = selected.size < 2;
    if (selectionBar.hidden) return;
    const actions = h("button", { type: "button", class: "primary" }, t("Aktionen ▾"));
    actions.onclick = () => menuBelow(actions, bulkMenu());
    selectionBar.replaceChildren(h("span", {}, t("{0} ausgewählt", selected.size)), actions,
      h("button", { type: "button", title: t("Auswahl aufheben"), "aria-label": t("Auswahl aufheben"), onclick: clearSelection }, "✕"));
  }

  /** Letzte Zeile eines Eintrags: die Tags, jedes führt zu seinen Notizen. */
  const tagLine = (tags: string[]) =>
    h("div", { class: "note-tags" }, "TAG: ", ...tags.flatMap((tag, i) => [
      i ? ", " : "",
      // Der Klick gilt dem Tag, nicht der Notiz darunter.
      h("a", { role: "link", onclick: (e: MouseEvent) => (e.stopPropagation(), setView({ kind: "tag", tag })) }, tag),
    ]));

  function item(n: Entry) {
    const el = h("button", {
      class: "note" + (n.path === session.path ? " active" : "") + (selected.has(n.path) ? " selected" : ""), role: "option", draggable: true,
      "aria-selected": String(selected.size ? selected.has(n.path) : n.path === session.path),
      onclick: (e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return (lead = n.path), select(n.path, e), focusNote(n.path);
        if (selected.size) clearSelection();
        anchor = lead = n.path;
        // Safari gibt angeklickten Knöpfen keinen Fokus; ohne ihn kommen die Pfeiltasten nicht an.
        openNote(n.path).then(() => focusNote(n.path));
      },
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        if (selected.size > 1 && selected.has(n.path)) return menu(e.clientX, e.clientY, bulkMenu());
        if (selected.size) clearSelection();
        anchor = lead = n.path;
        // Die Markierung wandert mit: erst die Notiz öffnen, dann ihr Menü zeigen.
        const { clientX, clientY } = e;
        openNote(n.path, false).then(() => (focusNote(n.path), menu(clientX, clientY, noteMenu(n.path))));
      },
      "data-path": n.path,
      // Eine markierte Notiz zieht die ganze Auswahl mit.
      ondragstart: (e: DragEvent) => {
        dragged = selected.has(n.path) ? [...selected] : [n.path];
        e.dataTransfer!.setData("text/x-note", dragged.join("\n"));
      },
      ondragend: () => (dragged = []),
    },
      h("div", { class: "note-marks" }, markBars(n.path)[0]),
      h("strong", {}, (meta.favorites.includes(n.path) ? "★ " : "") + n.title),
      h("span", {}, h("time", {}, when(n.modified)), " ", n.preview),
      view.kind !== "folder" && view.kind !== "root" && dirOf(n.path) ? h("small", {}, dirOf(n.path)) : null,
      n.tags.length ? tagLine(n.tags) : null);
    const color = COLORS[meta.colors[n.path]];
    if (color) {
      el.classList.add("marked");
      el.style.setProperty("--mark", color.value);
    }
    reorderTarget(el, n.path);
    return el;
  }

  function renderList() {
    selectionChanged();
    const titles = { all: t("Alle Notizen"), root: rootName(), favorites: t("Favoriten"), tasks: t("Aufgaben"), archive: t("Archiv"), trash: t("Papierkorb") };
    const folderTitle = view.kind === "folder" ? baseName(view.path) : view.kind === "archive" ? t("Archiv") : rootName();
    scope.hidden = !scopable();
    // In Papierkorb, Archiv und Aufgaben landet keine neue Notiz.
    listFoot.hidden = view.kind === "trash" || view.kind === "archive" || view.kind === "tasks";
    scopeLabel.textContent = t("Nur in „{0}“ suchen", folderTitle);
    listTitle.textContent = hits ? t("{0} Treffer", hits.length) : view.kind === "folder" ? baseName(view.path) : view.kind === "tag" ? `# ${view.tag}` : titles[view.kind];
    if (sortable()) {
      const key = view.kind === "folder" ? view.path : view.kind === "root" ? "" : keyOf("");
      const button = h("button", { type: "button", class: "sort-head", title: t("Sortierung wählen") }, `${listTitle.textContent} ▾`);
      button.onclick = () => menuBelow(button, sortMenu(key));
      listTitle.replaceChildren(button);
    }

    if (!hits && view.kind === "trash") {
      list.replaceChildren(...trashed.map((item) =>
        h("div", { class: "note" },
          h("strong", {}, trashName(item)),
          h("span", {}, t("gelöscht {0}", when(item.deleted))),
          h("div", { class: "row" },
            h("button", { onclick: () => attempt(async () => (toast(t("Wiederhergestellt: {0}", (await api.restore(item.id)) || trashName(item))), await refresh())) }, t("Wiederherstellen")),
            h("button", { class: "danger", onclick: () => attempt(async () => {
              if (await confirmBox(t("Endgültig löschen?"), t("„{0}“ kann danach nicht wiederhergestellt werden.", trashName(item)), t("Löschen"))) (await api.deleteForever(item.id), await refresh());
            }) }, t("Endgültig löschen"))))));
      if (!trashed.length) list.append(h("p", { class: "hint" }, t("Der Papierkorb ist leer.")));
      return;
    }

    if (!hits && view.kind === "tasks") {
      const tasks = listing.notes.filter((n) => !archived(n)).flatMap((n) => n.tasks.filter((item) => !item.done).map((item) => ({ n, item })));
      tasks.sort((a, b) => (a.item.due ?? "9999").localeCompare(b.item.due ?? "9999"));
      list.replaceChildren(...tasks.slice(0, limit).map(({ n, item }) =>
        h("button", { class: "note task" + (item.due && item.due <= today() ? " overdue" : ""), onclick: () => openNote(n.path) },
          h("strong", {}, `☐ ${item.text || t("(leer)")}`),
          h("span", {}, item.due ? t("fällig {0} · ", item.due.split("-").reverse().join(".")) : "", n.title))));
      if (!tasks.length) list.append(h("p", { class: "hint" }, t("Keine offenen Aufgaben. Aufgabenlisten legst du mit ☑ an, einen Termin mit 📅 2027-01-31.")));
      return;
    }

    const notes = visible();
    const groups = hits ? [] : folderGroups();
    let group = groups[0];
    list.replaceChildren(...notes.slice(0, limit).flatMap((n) => {
      const folder = dirOf(n.path);
      if (!groups.length || folder === group) return [item(n)];
      group = folder;
      return [groupHead(folder, groups[0]), item(n)];
    }));
    if (!notes.length) list.append(h("p", { class: "hint" }, hits ? t("Nichts gefunden.") : t("Noch keine Notizen.")));
    else if (groups.length && dirOf(notes[0].path) !== groups[0]) list.prepend(h("p", { class: "hint" }, t("Keine Notizen direkt in diesem Ordner.")));
  }

  /** Trennlinie mit dem Namen des Unterordners; ein Klick bietet Sortierung und Öffnen an. */
  function groupHead(folder: string, own: string) {
    const name = folder.slice(own ? own.length + 1 : 0).replaceAll("/", " / ");
    const head = h("button", { class: "group-head", title: t("Sortierung wählen") },
      folderIcon(COLORS[meta.colors[folder]]), h("span", { class: "label" }, `${name} ▾`));
    head.onclick = () => menuBelow(head, [{ label: t("Diesen Ordner öffnen"), run: () => setView({ kind: "folder", path: folder }) }, ...sortMenu(folder)]);
    return head;
  }

  /**
   * Zwei Striche an festen Plätzen: erst der Ordner, dann die Notiz. Ohne Farbe bleibt der Platz leer.
   * Ein Ordner ohne eigene Farbe übernimmt die des übergeordneten.
   */
  function markBars(path: string): HTMLElement[] {
    let folder = dirOf(path);
    while (folder && !meta.colors[folder]) folder = dirOf(folder);
    return [
      // Der Hauptordner gilt nur für Notizen, die direkt darin liegen.
      { color: folder || !dirOf(path) ? COLORS[meta.colors[folder]] : undefined, what: t("Ordner „{0}“", folder ? baseName(folder) : rootName()) },
      { color: COLORS[meta.colors[path]], what: t("Notiz") },
    ].map(({ color, what }) => {
      const bar = h("span", {});
      if (color) {
        // Eigener Hinweis statt "title": erscheint sofort.
        bar.dataset.tip = `${what}: ${color.name}`;
        bar.setAttribute("aria-label", bar.dataset.tip);
        bar.setAttribute("role", "img");
        bar.style.setProperty("--mark", color.value);
      }
      return bar;
    });
  }

  function renderNote() {
    const open = session.path !== null;
    content.hidden = !open;
    empty.hidden = open;
    if (!open) return;
    const path = session.path!;
    if (document.activeElement !== title) title.value = titleOf(path);
    noteMarks.replaceChildren(...markBars(path));
    const parts = dirOf(path).split("/").filter(Boolean);
    const crumb = (name: string, next: View) => h("button", { type: "button", title: t("Diesen Ordner öffnen"), onclick: () => setView(next) }, name);
    const trail = parts.length
      ? parts.map((name, i) => crumb(name, { kind: "folder", path: parts.slice(0, i + 1).join("/") }))
      : [crumb(rootName(), { kind: "root" })];
    crumbs.replaceChildren(folderIcon(COLORS[meta.colors[dirOf(path)]]), ...trail.flatMap((el, i) => (i ? [h("span", {}, "›"), el] : [el])));
    const favorite = meta.favorites.includes(path);
    star.textContent = favorite ? "★" : "☆";
    star.setAttribute("aria-pressed", String(favorite));
    const name = titleOf(path).toLowerCase();
    const linking = listing.notes.filter((n) => n.path !== path && n.links.some((l) => l.toLowerCase() === name || l.toLowerCase() === path.toLowerCase().replace(/\.md$/, "") || resolveLink(dirOf(n.path), l) === path));
    backlinks.hidden = !linking.length;
    backlinks.replaceChildren(h("span", {}, t("Verweise hierher:")), ...linking.map((n) => h("button", { onclick: () => openNote(n.path) }, n.title)));
  }

  function render() {
    renderNav();
    renderList();
    renderNote();
  }

  const sizeText = (bytes: number) =>
    bytes < 1024 * 1024 ? `${bytes ? Math.max(1, Math.round(bytes / 1024)) : 0} KB` : `${(bytes / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`;

  /** Größe der Notiz samt Anhängen in der Statuszeile. */
  const refreshSize = debounce(async () => {
    const path = session.path;
    const size = path ? await api.noteSize(path).catch(() => null) : null;
    if (path !== session.path) return;
    weight.textContent = size ? sizeText(size.note + size.attachments) : "";
    weight.title = size ? t("Notiz {0}, Anhänge {1} ({2} Datei(en))", sizeText(size.note), sizeText(size.attachments), size.files) : "";
  }, 300);

  const refreshWords = debounce(() => {
    const text = source ? source.text : editor.state.doc.textBetween(0, editor.state.doc.content.size, " ");
    const n = text.split(/\s+/).filter(Boolean).length;
    words.textContent = `${n} ${n === 1 ? t("Wort") : t("Wörter")}`;
  }, 250);

  // ---------------------------------------------------------- Aktionen

  /** "used" merkt die Notiz als zuletzt verwendet vor. */
  async function openNote(path: string, used = true) {
    await attempt(async () => {
      if (path !== session.path) {
        autosave.cancel();
        find.close();
        await session.open(path);
        page.parentElement!.scrollTop = 0;
        if (used) {
          meta.recent = [path, ...meta.recent.filter((p) => p !== path)].slice(0, 500);
          await saveMeta();
        }
      }
      await refresh();
    });
  }

  const targetFolder = () => (view.kind === "folder" ? view.path : rootShown() ? "" : listing.folders.find((f) => !inFolder(f, ARCHIVE) && f !== TEMPLATE_DIR) ?? "");

  const fill = (text: string) => text.replace(/\{\{(?:datum|date)\}\}/g, new Date().toLocaleDateString(locale));
  const ownTemplates = () => listing.notes.filter((n) => dirOf(n.path) === TEMPLATE_DIR);

  /** Mitgelieferte und eigene. Eine eigene mit dem Namen einer mitgelieferten ersetzt diese. */
  function allTemplates(): Template[] {
    const own = ownTemplates();
    const builtIns = TEMPLATES.map((builtIn): Template => ({ key: builtIn.name, name: builtIn.name, builtIn, path: own.find((n) => builtIn.names.includes(n.title))?.path }));
    const others = own.filter((n) => !TEMPLATES.some((b) => b.names.includes(n.title))).map((n): Template => ({ key: n.path, name: n.title, path: n.path }));
    return [...builtIns, ...others.sort((a, b) => a.name.localeCompare(b.name, locale))];
  }

  const templateText = async (t: Template) => (t.path ? (await api.read(t.path)).content : t.builtIn!.body);

  /** Ohne Angaben gilt die in den Einstellungen gewählte Vorlage. */
  async function newNote(name?: string, body?: string, template?: Template) {
    await attempt(async () => {
      if (name === undefined) {
        template ??= allTemplates().find((t) => t.key === meta.template);
        if (template) [name, body] = [template.builtIn ? fill(template.builtIn.title) : template.name, fill(await templateText(template))];
      }
      // Ein gelöschter Standardordner darf nicht unbemerkt neu entstehen.
      const fixed = meta.newFolder;
      let folder = (fixed === "" && rootShown()) || (fixed && listing.folders.includes(fixed)) ? fixed : targetFolder();
      // Ohne jeden Ordner wird zuerst einer angelegt.
      if (!folder && !rootShown()) {
        folder = (await newFolder("")) ?? "";
        if (!folder) return;
      }
      // Bilder und Anhänge der Vorlage bleiben auch von der neuen Notiz aus erreichbar.
      if (template?.path && body) body = rewriteLinks(body, TEMPLATE_DIR, folder);
      const path = await api.create(folder, name ?? t("Unbenannt"), body ?? "");
      if (view.kind !== "folder") view = { kind: "all" };
      else if (view.path !== folder) view = folder ? { kind: "folder", path: folder } : { kind: "root" };
      search.value = "";
      hits = null;
      await openNote(path);
      title.focus();
      title.select();
    });
  }

  const fromTemplate = (t: Template) => newNote(undefined, undefined, t);

  async function saveAsTemplate(path: string) {
    const name = await ask(t("Name der Vorlage"), titleOf(path), t("Speichern"));
    if (!name) return;
    await attempt(async () => {
      if (session.path === path) await session.save();
      const content = rewriteLinks((await api.read(path)).content, dirOf(path), TEMPLATE_DIR);
      const existing = ownTemplates().find((n) => n.title.toLowerCase() === name.toLowerCase());
      if (existing) {
        if (!(await confirmBox(t("Vorlage ersetzen?"), t("Die Vorlage „{0}“ gibt es schon.", existing.title), t("Ersetzen")))) return;
        const result = await api.save(existing.path, content, (await api.read(existing.path)).hash);
        if (result.status !== "saved") throw new Error(t("Die Vorlage wurde gerade geändert. Bitte noch einmal versuchen."));
      } else await api.create(TEMPLATE_DIR, name, content);
      await refresh();
      toast(t("Als Vorlage „{0}“ gespeichert", name));
    });
  }

  async function createTemplate(name: string, content: string): Promise<string> {
    const path = await api.create(TEMPLATE_DIR, name, content);
    await refresh();
    return path;
  }

  const manageTemplates = () =>
    templateDialog({
      list: allTemplates,
      async create() {
        const name = await ask(t("Name der Vorlage"), "", t("Anlegen"));
        return name ? createTemplate(name, `# ${name}\n\n`).catch((e) => (report(e), null)) : null;
      },
      edit: (t) => attempt(async () => openNote(t.path ?? (await createTemplate(t.name, t.builtIn!.body)))),
      rename: (item) => attempt(async () => {
        const name = await ask(t("Neuer Name"), item.name, t("Umbenennen"));
        if (!name || name === item.name) return;
        await relocateNote(item.path!, TEMPLATE_DIR, name);
        await refresh();
      }),
      duplicate: (item) => attempt(async () => createTemplate(t("{0} (Kopie)", item.name), await templateText(item))),
      remove: (t) => trashNote(t.path!),
      open: openNote,
    });

  async function templateMenu(anchor: Element) {
    menuBelow(anchor, [
      { label: t("Leere Notiz"), run: () => newNote(t("Unbenannt"), "") },
      ...allTemplates().map((t) => ({ label: t.name, run: () => fromTemplate(t) })),
      { label: "", separator: true },
      { label: t("Vorlagen verwalten …"), run: manageTemplates },
      { label: t("Importieren (ZIP, PDF, HTML, OneNote, Evernote) …"), run: importFiles },
    ]);
  }

  async function newMainFolder() {
    const name = await ask(t("Name des Ordners"), "", t("Anlegen"));
    if (!name) return;
    await attempt(async () => {
      const path = await api.createFolder("", name);
      await setMain(path, true);
      await refresh();
      setView({ kind: "folder", path });
    });
  }

  async function newFolder(parent: string) {
    const name = await ask(t("Name des Ordners"), "", t("Anlegen"));
    if (!name) return null;
    let path: string | null = null;
    await attempt(async () => {
      path = await api.createFolder(parent, name);
      // Ohne Hauptordner angelegt, bleibt er auch dann oben, wenn dieser wiederkommt.
      if (!parent && !rootShown()) {
        meta.mains.push(path);
        await saveMeta();
      }
      await refresh();
      setView({ kind: "folder", path });
    });
    return path as string | null;
  }

  function replacePaths(from: string, to: string) {
    const map = (p: string) => (inFolder(p, from) ? to + p.slice(from.length) : p);
    const closed = [...collapsed].map(map);
    collapsed.clear();
    for (const folder of closed) collapsed.add(folder);
    meta.favorites = meta.favorites.map(map);
    meta.recent = meta.recent.map(map);
    meta.colors = Object.fromEntries(Object.entries(meta.colors).map(([p, color]) => [map(p), color]));
    if (meta.sort) meta.sort = Object.fromEntries(Object.entries(meta.sort).map(([p, mode]) => [map(p), mode]));
    if (meta.order) meta.order = Object.fromEntries(Object.entries(meta.order).map(([p, paths]) => [map(p), paths.map(map)]));
    // Nur oberste Ordner können neben dem Hauptordner stehen.
    meta.mains = meta.mains.map(map).filter((p) => !p.includes("/"));
    if (meta.newFolder) meta.newFolder = map(meta.newFolder);
    if (meta.template?.endsWith(".md")) meta.template = map(meta.template);
    return saveMeta();
  }

  /** Verschiebt oder benennt einen Ordner um. Links von und nach innen werden angepasst. */
  async function relocateFolder(path: string, parent: string, name: string) {
    autosave.cancel();
    await session.flush();
    // Betroffen sind die Notizen im Ordner und solche, die hinein verlinken.
    const affected = listing.notes
      .filter((n) => inFolder(n.path, path) || n.links.some((l) => inFolder(resolveLink(dirOf(n.path), l) ?? "", path)))
      .map((n) => n.path);
    let to = path;
    const moved = (p: string) => (inFolder(p, path) ? to + p.slice(path.length) : p);
    const fix = async (old: string) => {
      const note = await api.read(moved(old));
      const updated = rewriteLinks(note.content, dirOf(old), dirOf(moved(old)), moved);
      if (updated !== note.content) await api.save(moved(old), updated, note.hash);
    };
    const open = session.path;
    const job = async () => {
      to = await api.relocate(path, parent, name);
      for (const n of affected) await fix(n).catch(report);
      return to;
    };
    if (open && affected.includes(open)) await session.move(async () => (await job(), moved(open)));
    else await job();
    await replacePaths(path, to);
    return to;
  }

  /** Stellt einen obersten Ordner neben den Hauptordner oder darunter. */
  async function setMain(path: string, main: boolean) {
    meta.mains = meta.mains.filter((p) => p !== path);
    if (main) meta.mains.push(path);
    else rootOpen = true;
    await saveMeta();
    render();
  }

  async function makeMain(path: string) {
    const to = dirOf(path) ? await relocateFolder(path, "", baseName(path)) : path;
    if (view.kind === "folder" && inFolder(view.path, path)) view = { kind: "folder", path: to + view.path.slice(path.length) };
    await setMain(to, true);
    await refresh();
  }

  async function moveFolder(path: string, parent: string) {
    // Auf den Hauptordner gezogen heißt: darunter.
    if (!parent && meta.mains.includes(path)) return setMain(path, false);
    if (parent === dirOf(path)) return;
    if (inFolder(parent, path)) return toast(t("Ein Ordner kann nicht in sich selbst verschoben werden."));
    const to = await relocateFolder(path, parent, baseName(path));
    if (view.kind === "folder" && inFolder(view.path, path)) view = { kind: "folder", path: to + view.path.slice(path.length) };
    collapsed.delete(parent);
    await saveMeta();
    await refresh();
    toast(parent ? t("„{0}“ nach „{1}“ verschoben", baseName(path), parent) : t("„{0}“ ist jetzt in „{1}“", baseName(path), rootName()));
  }

  function folderMenu(path: string): MenuItem[] {
    return [
      colorSwatches([path]),
      { label: t("Neuer Unterordner"), run: () => newFolder(path) },
      ...(rootShown() && (dirOf(path) || meta.mains.includes(path)) ? [{ label: t("In „{0}“ verschieben", rootName()), run: () => attempt(async () => void (await moveFolder(path, ""))) }] : []),
      ...(!rootShown() || meta.mains.includes(path) ? [] : [{ label: t("Neben „{0}“ stellen", rootName()), run: () => attempt(() => makeMain(path)) }]),
      {
        label: t("Umbenennen"), run: async () => {
          const name = await ask(t("Ordner umbenennen"), baseName(path), t("Umbenennen"));
          if (!name) return;
          await attempt(async () => {
            const to = await relocateFolder(path, dirOf(path), name);
            setView({ kind: "folder", path: to });
          });
        },
      },
      { label: t("Alle Notizen als PDF exportieren"), run: () => exportFolder(path, "pdf") },
      { label: t("Alle Notizen als HTML exportieren"), run: () => exportFolder(path, "html") },
      { label: t("Alle Notizen als Markdown exportieren"), run: () => exportFolder(path, "md") },
      { label: t("Ordner als ZIP exportieren"), run: () => exportZip(listing.notes.filter((n) => inFolder(n.path, path)).map((n) => n.path), baseName(path), dirOf(path)) },
      {
        label: t("In den Papierkorb"), danger: true, run: () => attempt(async () => {
          if (session.path && inFolder(session.path, path)) (await session.flush(), await session.forget());
          await api.trash(path);
          meta.colors = Object.fromEntries(Object.entries(meta.colors).filter(([p]) => !inFolder(p, path)));
          meta.mains = meta.mains.filter((p) => p !== path);
          for (const byFolder of [meta.sort, meta.order]) for (const p of Object.keys(byFolder ?? {})) if (inFolder(p, path)) delete byFolder![p];
          await saveMeta();
          setView({ kind: "all" });
        }),
      },
    ];
  }

  /** Verschieben oder Umbenennen, inklusive Anpassung der relativen Links. */
  /** Verweise in mitgezogene Anhangsordner zeigen an deren neuen Platz. */
  const followAttachments = (folders: [string, string][]) => (target: string) => {
    const hit = folders.find(([old]) => target.startsWith(`${old}/`));
    return hit ? hit[1] + target.slice(hit[0].length) : target;
  };

  async function relocateNote(path: string, folder: string, name: string) {
    let to = path;
    const job = async () => {
      to = await api.relocate(path, folder, name);
      if (to !== path) {
        const attachments = await api.moveAttachments(path, to);
        const note = await api.read(to);
        const updated = rewriteLinks(note.content, dirOf(path), dirOf(to), followAttachments(attachments ? [attachments] : []));
        if (updated !== note.content) await api.save(to, updated, note.hash);
      }
      return to;
    };
    if (session.path === path) await session.move(job);
    else await job();
    await replacePaths(path, to);
    return to;
  }

  async function moveNote(path: string, folder: string) {
    if (dirOf(path) === folder) return;
    await relocateNote(path, folder, titleOf(path));
    await refresh();
    toast(t("Verschoben nach „{0}“", folder || rootName()));
  }

  async function rename() {
    const path = session.path;
    const name = title.value.trim();
    if (!path || !name || name === titleOf(path)) return void renderNote();
    await attempt(async () => {
      const old = titleOf(path);
      const linking = listing.notes.filter((n) => n.path !== path && n.links.some((l) => l.toLowerCase() === old.toLowerCase()));
      const to = await relocateNote(path, dirOf(path), name);
      if (linking.length && (await confirmBox(t("Links anpassen?"), t("{0} Notiz(en) verweisen auf „{1}“. Die Links auf „{2}“ ändern?", linking.length, old, titleOf(to)), t("Anpassen")))) {
        const escaped = old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        for (const n of linking) {
          const note = await api.read(n.path);
          await api.save(n.path, note.content.replace(new RegExp(`\\[\\[${escaped}(?=[\\]|#])`, "gi"), `[[${titleOf(to)}`), note.hash);
        }
      }
      await refresh();
    });
  }

  async function trashNote(path: string) {
    await attempt(async () => {
      if (session.path === path) {
        autosave.cancel();
        await session.flush();
        await session.forget();
      }
      await api.trash(path);
      meta.favorites = meta.favorites.filter((p) => p !== path);
      meta.recent = meta.recent.filter((p) => p !== path);
      delete meta.colors[path];
      await saveMeta();
      await refresh();
      toast(t("In den Papierkorb gelegt"));
    });
  }

  function toggleFavorite(path: string) {
    meta.favorites = meta.favorites.includes(path) ? meta.favorites.filter((p) => p !== path) : [...meta.favorites, path];
    saveMeta();
    render();
  }

  /** Ändert die Tags in den Dateien selbst; offene Eingaben werden vorher gespeichert. */
  async function editTags(paths: string[], change: (markdown: string) => string) {
    let failed = 0;
    const job = async (path: string) => {
      const note = await api.read(path);
      const updated = change(note.content);
      if (updated !== note.content && (await api.save(path, updated, note.hash)).status !== "saved") failed++;
      return path;
    };
    await attempt(async () => {
      if (session.path && paths.includes(session.path) && session.inConflict) return toast(t("Bitte zuerst den Konflikt der offenen Notiz lösen."));
      try {
        for (const path of paths) {
          if (session.path === path) {
            autosave.cancel();
            await session.move(job);
          } else await job(path);
        }
      } finally {
        await refresh();
      }
      if (failed) toast(t("{0} Notiz(en) wurden gerade anderswo geändert. Bitte noch einmal versuchen.", failed));
    });
  }

  function tagDialog(paths: string[]) {
    const has = (path: string, tag: string) => !!entry(path)?.tags.some((t) => t.toLowerCase() === tag.toLowerCase());
    const others = [...new Map(listing.notes.flatMap((n) => n.tags).map((t) => [t.toLowerCase(), t])).values()]
      .filter((t) => !paths.every((p) => has(p, t)))
      .sort((a, b) => a.localeCompare(b, locale));
    const input = h("input", { type: "text", placeholder: t("Neuer Tag"), "aria-label": t("Neuer Tag"), spellcheck: false });
    dialog<string>((close) => [
      h("h2", {}, t("Tag hinzufügen")),
      h("form", { onsubmit: (e: Event) => (e.preventDefault(), close(input.value)) }, input),
      ...(others.length ? [h("div", { class: "choices" }, ...others.map((t) => h("button", { onclick: () => close(t) }, `# ${t}`)))] : []),
      h("footer", {}, h("button", { onclick: () => close(null) }, t("Abbrechen")), h("button", { class: "primary", onclick: () => close(input.value) }, t("Hinzufügen"))),
    ]).then((choice) => {
      if (choice === null) return;
      const tag = tagName(choice);
      if (!tag) return toast(t("Ein Tag braucht mindestens einen Buchstaben."));
      const missing = paths.filter((p) => !has(p, tag));
      if (missing.length) editTags(missing, (markdown) => addTag(markdown, tag));
    });
    input.focus();
  }

  async function copyLink(path: string) {
    const link = wikiLinkTo(path, listing.notes.map((n) => n.path));
    if (!link) return toast(t("Der Titel enthält [ ] | oder #. Bitte die Notiz zuerst umbenennen."));
    await attempt(async () => {
      await navigator.clipboard.writeText(link);
      toast(t("Link kopiert – in der anderen Notiz mit ") + keyLabel("Mod+V") + t(" einfügen"));
    });
  }

  const colorSwatches = (paths: string[]) => ({
    label: t("Farbe"),
    swatches: [
      { title: t("Ohne Farbe"), color: "transparent", active: paths.every((p) => !meta.colors[p]), run: () => setColor(paths, null) },
      ...Object.entries(COLORS).map(([key, c]) => ({ title: c.name, color: c.value, active: paths.every((p) => meta.colors[p] === key), run: () => setColor(paths, key) })),
    ],
  });

  function bulkMenu(): (MenuItem | false)[] {
    const paths = [...selected];
    const notes = paths.flatMap((p) => entry(p) ?? []);
    const tags = [...new Map(notes.flatMap((n) => n.tags).map((t) => [t.toLowerCase(), t])).values()].sort((a, b) => a.localeCompare(b, locale));
    const allFavorites = paths.every((p) => meta.favorites.includes(p));
    const inArchive = paths.every((p) => inFolder(p, ARCHIVE));
    return [
      { label: allFavorites ? t("Aus Favoriten entfernen") : t("Zu Favoriten hinzufügen"), run: () => {
        meta.favorites = allFavorites ? meta.favorites.filter((p) => !paths.includes(p)) : [...new Set([...meta.favorites, ...paths])];
        saveMeta();
        render();
      } },
      colorSwatches(paths),
      { label: t("Tag hinzufügen …"), run: () => tagDialog(paths) },
      ...tags.map((tag) => ({ label: t("Tag „{0}“ entfernen", tag), run: () => editTags(paths, (markdown) => removeTag(markdown, tag)) })),
      { label: t("Links kopieren"), run: () => copyLinks(paths) },
      { label: t("Verschieben …"), run: () => moveMenu(paths) },
      { label: inArchive ? t("Aus dem Archiv holen") : t("Archivieren"), run: () => attempt(() => moveMany(paths, inArchive ? "" : ARCHIVE)) },
      { label: "", separator: true },
      { label: t("Als PDF exportieren"), run: () => exportNotes(notes, "pdf") },
      { label: t("Als HTML exportieren"), run: () => exportNotes(notes, "html") },
      { label: t("Als Markdown exportieren"), run: () => exportNotes(notes, "md") },
      { label: t("Als ZIP exportieren"), run: () => exportZip(paths, t("Notizen"), "") },
      { label: "", separator: true },
      { label: t("{0} Notizen in den Papierkorb", paths.length), danger: true, run: () => trashMarked(paths) },
    ];
  }

  /** Erst alle verschieben, dann die Links anpassen: so bleiben Verweise untereinander richtig. */
  async function moveMany(paths: string[], folder: string) {
    const moved = new Map<string, string>();
    const open = session.path;
    autosave.cancel();
    const job = async () => {
      for (const p of paths) if (dirOf(p) !== folder) moved.set(p, await api.relocate(p, folder, titleOf(p)));
      const folders: [string, string][] = [];
      for (const [from, to] of moved) {
        const attachments = await api.moveAttachments(from, to);
        if (attachments) folders.push(attachments);
      }
      const follow = followAttachments(folders);
      for (const [from, to] of moved) {
        const note = await api.read(to);
        const updated = rewriteLinks(note.content, dirOf(from), folder, (t) => moved.get(t) ?? follow(t));
        if (updated !== note.content) await api.save(to, updated, note.hash);
      }
    };
    try {
      if (open && paths.includes(open)) await session.move(async () => (await job(), moved.get(open) ?? open));
      else (await session.flush(), await job());
    } finally {
      for (const [from, to] of moved) await replacePaths(from, to);
      selected.clear();
      await refresh();
    }
    toast(moved.size === 1 ? t("1 Notiz verschoben") : t("{0} Notizen verschoben", moved.size));
  }

  /** Eine Notiz geht direkt in den Papierkorb, mehrere erst nach Rückfrage. */
  async function trashMarked(paths: string[]) {
    if (paths.length === 1) return trashNote(paths[0]);
    if (await confirmBox(t("In den Papierkorb?"), t("{0} Notizen werden in den Papierkorb gelegt. Von dort kannst du sie wiederherstellen.", paths.length), t("In den Papierkorb"))) await trashNotes(paths);
  }

  async function trashNotes(paths: string[]) {
    await attempt(async () => {
      if (session.path && paths.includes(session.path)) {
        autosave.cancel();
        await session.flush();
        await session.forget();
      }
      for (const path of paths) {
        await api.trash(path);
        meta.favorites = meta.favorites.filter((p) => p !== path);
        meta.recent = meta.recent.filter((p) => p !== path);
        delete meta.colors[path];
      }
      await saveMeta();
      selected.clear();
      await refresh();
      toast(t("{0} Notizen in den Papierkorb gelegt", paths.length));
    });
  }

  async function copyLinks(paths: string[]) {
    const all = listing.notes.map((n) => n.path);
    const links = paths.flatMap((p) => wikiLinkTo(p, all) ?? []);
    await attempt(async () => {
      await navigator.clipboard.writeText(links.join("\n"));
      const skipped = paths.length - links.length;
      toast(t("{0} Links kopiert{1}", links.length, skipped ? t(", {0} Titel mit [ ] | oder # ausgelassen", skipped) : ""));
    });
  }

  function setColor(paths: string[], color: string | null) {
    for (const path of paths) {
      if (color) meta.colors[path] = color;
      else delete meta.colors[path];
    }
    saveMeta();
    render();
  }

  function moveMenu(paths: string[]) {
    const targets = [...(rootShown() ? [""] : []), ...listing.folders].filter((f) => paths.some((p) => f !== dirOf(p)));
    dialog<string>((close) => [
      h("h2", {}, t("Verschieben nach")),
      h("div", { class: "choices" }, ...targets.map((f) => h("button", { onclick: () => close("/" + f) }, f || rootName()))),
      h("footer", {}, h("button", { onclick: () => close(null) }, t("Abbrechen"))),
    ]).then((choice) => choice !== null && attempt(() => (paths.length > 1 ? moveMany(paths, choice.slice(1)) : moveNote(paths[0], choice.slice(1)))));
  }

  function noteMenu(path: string): (MenuItem | false)[] {
    const inArchive = inFolder(path, ARCHIVE);
    return [
      { label: meta.favorites.includes(path) ? t("Aus Favoriten entfernen") : t("Zu Favoriten (oben anheften)"), run: () => toggleFavorite(path) },
      colorSwatches([path]),
      { label: t("Link kopieren"), run: () => copyLink(path) },
      { label: t("Tag hinzufügen …"), run: () => tagDialog([path]) },
      ...(listing.notes.find((n) => n.path === path)?.tags ?? []).map((tag) => ({ label: t("Tag „{0}“ entfernen", tag), run: () => editTags([path], (markdown) => removeTag(markdown, tag)) })),
      { label: t("Duplizieren"), run: () => attempt(async () => openNote(await api.duplicate(path))) },
      dirOf(path) !== TEMPLATE_DIR && { label: t("Als Vorlage speichern …"), run: () => saveAsTemplate(path) },
      { label: t("Verschieben …"), run: () => moveMenu([path]) },
      { label: inArchive ? t("Aus dem Archiv holen") : t("Archivieren"), run: () => attempt(() => moveNote(path, inArchive ? "" : ARCHIVE)) },
      { label: "", separator: true },
      { label: t("Drucken / PDF …"), hint: keyLabel("Mod+P"), run: () => printNote(path) },
      { label: t("Als HTML exportieren"), run: () => exportNote(path, "html") },
      { label: t("Als Markdown exportieren"), run: () => exportNote(path, "md") },
      { label: t("Als ZIP exportieren"), run: () => exportZip([path], titleOf(path), dirOf(path)) },
      { label: t("Versionsverlauf"), run: () => showHistory(path) },
      { label: t("Im Dateimanager zeigen"), run: () => attempt(() => api.openAttachment(path, true)) },
      { label: "", separator: true },
      { label: t("In den Papierkorb"), danger: true, run: () => trashNote(path) },
    ];
  }

  // ---------------------------------------------------------- Anhänge und Links

  /** Dreht oder beschneidet das ausgewählte Bild. Gespeichert wird eine neue Datei neben der Notiz. */
  async function editImage(action: "left" | "right" | "crop") {
    const { selection } = editor.state;
    const node = (selection as { node?: typeof editor.state.doc }).node;
    const path = session.path;
    if (!path || node?.type.name !== "image") return;
    const src: string = node.attrs.src;
    const file = isExternal(src) ? null : resolveLink(dirOf(path), src);
    if (file === null) return toast(t("Bearbeiten lassen sich nur Bilder, die bei der Notiz gespeichert sind."));
    await attempt(async () => {
      const data = await api.readBytes(file);
      const mime = mimeOf(file);
      const edited = action === "crop" ? await cropDialog(data, mime) : await rotateImage(data, mime, action === "left" ? -1 : 1);
      // Während des Dialogs kann die Notiz gewechselt oder neu geladen worden sein.
      if (!edited || session.path !== path || editor.state.doc.nodeAt(selection.from) !== node) return;
      const base = titleOf(file).replace(/\.[a-z]+$/i, "").replace(/ bearbeitet( \d+)?$/, "");
      const link = await api.attach(path, t("{0} bearbeitet.{1}", base, edited.extension), edited.data);
      // Der Maßstab der Anzeige bleibt erhalten.
      const width = node.attrs.width ? Math.round((node.attrs.width * edited.width) / edited.naturalWidth) : null;
      const tr = editor.state.tr.setNodeMarkup(selection.from, undefined, { ...node.attrs, src: encodeLink(link), width });
      // Das Bild bleibt ausgewählt, damit man gleich weiterbearbeiten kann.
      editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, selection.from)));
    });
  }

  /**
   * Eigenes Menü bei markiertem Text und auf Bildern. Sonst bleibt das Menü des Systems mit
   * Einfügen und Rechtschreibvorschlägen.
   */
  let hadSelection = false;
  let markedCells: CellSelection | null = null;
  editorElement.addEventListener("mousedown", (e) => {
    if (e.button !== 2 && !e.ctrlKey) return;
    markedCells = editor.state.selection instanceof CellSelection ? editor.state.selection : null;
    const { from, to, empty } = editor.state.selection;
    const at = editor.view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos ?? -1;
    hadSelection = !empty && at >= from && at <= to;
  }, true);
  editorElement.addEventListener("contextmenu", (e) => {
    const picture = (e.target as HTMLElement).closest(".picture");
    const anchor = (e.target as HTMLElement).closest("a");
    const linked = anchor && fileOf(anchor.getAttribute("href") ?? "");
    if (linked) {
      e.preventDefault();
      hadSelection = false;
      return menu(e.clientX, e.clientY, fileMenu(linked, linkRange(anchor)));
    }
    const cell = (e.target as HTMLElement).closest("td, th");
    // Markierter Text behält sein Menü zum Gestalten; sonst gilt in Tabellen das Tabellenmenü.
    if (cell && !picture && (markedCells || !hadSelection)) {
      e.preventDefault();
      hadSelection = false;
      aimAtCell(editor, cell, markedCells);
      return menu(e.clientX, e.clientY, tableMenu(editor));
    }
    if (!picture && !hadSelection) return;
    hadSelection = false;
    e.preventDefault();
    if (picture) {
      const at = editor.view.posAtDOM(picture, 0);
      editor.commands.setNodeSelection(at);
      const image = fileOf(editor.state.doc.nodeAt(at)?.attrs.src ?? "");
      return menu(e.clientX, e.clientY, [
        { label: t("Nach links drehen"), run: () => editImage("left") },
        { label: t("Nach rechts drehen"), run: () => editImage("right") },
        { label: t("Zuschneiden …"), run: () => editImage("crop") },
        ...(image ? [{ label: "", separator: true }, ...fileMenu(image, { from: at, to: at + 1 })] : []),
      ]);
    }
    const chain = () => editor.chain().focus();
    menu(e.clientX, e.clientY, [
      { label: t("Ausschneiden"), hint: keyLabel("Mod+X"), run: () => (editor.commands.focus(), document.execCommand("cut")) },
      { label: t("Kopieren"), hint: keyLabel("Mod+C"), run: () => (editor.commands.focus(), document.execCommand("copy")) },
      { label: "", separator: true },
      { label: t("Fett"), hint: keyLabel("Mod+B"), run: () => chain().toggleBold().run() },
      { label: t("Kursiv"), hint: keyLabel("Mod+I"), run: () => chain().toggleItalic().run() },
      { label: t("Unterstrichen"), hint: keyLabel("Mod+U"), run: () => chain().toggleUnderline().run() },
      { label: "", separator: true },
      ...colorMenu(editor),
      ...markerMenu(editor),
      { label: "", separator: true },
      { label: "Link …", run: () => tools.link() },
      { label: t("Formatierung entfernen"), run: () => clearFormat(editor) },
    ]);
  });

  async function insertFiles(list: File[], pos?: number) {
    const path = session.path;
    if (!path) return;
    source?.flush();
    if (pos !== undefined) editor.commands.setTextSelection(pos);
    for (const file of list) {
      await attempt(async () => {
        const name = file.name || t("Bild.{0}", file.type.split("/")[1] ?? "png");
        // Bilder aus der Zwischenablage heißen immer gleich.
        const unique = name === "image.png" ? t("Bild {0}.png", new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")) : name;
        const link = encodeLink(await api.attach(path, unique, new Uint8Array(await file.arrayBuffer())));
        if (session.path !== path) return;
        source?.flush();
        const picture = isImage(unique);
        editor.chain().focus().insertContent(
          picture ? { type: "image", attrs: { src: link, alt: unique.replace(/\.[^.]+$/, "") } }
            : [{ type: "text", text: unique, marks: [{ type: "link", attrs: { href: link } }] }, { type: "text", text: " " }],
        ).run();
      });
    }
  }
  files.addEventListener("change", () => {
    insertFiles([...(files.files ?? [])]);
    files.value = "";
  });

  // ---------------------------------------------------------- Dateien in Notizen

  /** Der Pfad einer angehängten Datei; null bei Weblinks, Notizen und allem außerhalb des Ordners. */
  function fileOf(href: string) {
    if (!href || isExternal(href) || href.startsWith("#")) return null;
    const path = resolveLink(dirOf(session.path ?? ""), href);
    return path === null || entry(path) || /\.(md|markdown)$/i.test(path) ? null : path;
  }

  const openFile = (path: string) => attempt(async () => {
    const done = await api.openAttachment(path);
    if (done === "revealed") toast(t("Aus Sicherheitsgründen wird die Datei nur im Ordner gezeigt."));
    if (done === "saved") toast(t("Entschlüsselte Kopie gespeichert."));
  });
  const downloadFile = (path: string) => attempt(async () => {
    if (await api.saveAttachment(path)) toast(t("Datei gespeichert"));
  });
  const extractFile = (path: string) => attempt(async () => {
    if (await api.extractAttachment(path)) toast(t("Entpackt"));
  });

  async function renameFile(file: string) {
    const old = baseName(file);
    let name = await ask(t("Neuer Name"), old);
    if (!name || name === old) return;
    const ending = /\.[^.]+$/.exec(old)?.[0];
    if (ending && !name.includes(".")) name += ending;
    await attempt(async () => {
      await session.move(async (current) => {
        const users = await api.attachmentUsers(file);
        const to = await api.renameAttachment(file, name);
        for (const path of users) {
          const note = await api.read(path);
          const updated = retarget(note.content, dirOf(path), file, to);
          if (updated !== note.content) await api.save(path, updated, note.hash);
        }
        return current;
      });
      await refresh();
    });
  }

  /** Nimmt den Verweis aus der Notiz; die Datei selbst wandert nur in den Papierkorb, wenn niemand sonst sie braucht. */
  async function deleteFile(file: string, range: { from: number; to: number }) {
    const path = session.path;
    const doc = editor.state.doc;
    if (!(await confirmBox(t("Datei löschen?"), t("„{0}“ wird aus der Notiz entfernt und in den Papierkorb gelegt.", baseName(file)), t("Löschen")))) return;
    if (session.path !== path || editor.state.doc !== doc) return;
    editor.chain().focus().deleteRange(range).run();
    await attempt(async () => {
      await session.save();
      if (session.dirty) return;
      if ((await api.attachmentUsers(file)).length) toast(t("Der Verweis ist entfernt. Die Datei bleibt, weil sie noch verwendet wird."));
      else await api.trash(file);
      await refresh();
    });
  }

  const fileMenu = (file: string, range: { from: number; to: number }): MenuItem[] => [
    { label: t("Öffnen"), run: () => openFile(file) },
    ...(isArchive(file) ? [{ label: t("Entpacken …"), run: () => extractFile(file) }] : []),
    { label: t("Herunterladen …"), run: () => downloadFile(file) },
    { label: t("Im Dateimanager zeigen"), run: () => attempt(() => api.openAttachment(file, true)) },
    { label: "", separator: true },
    { label: t("Umbenennen …"), run: () => renameFile(file) },
    { label: t("Löschen …"), run: () => deleteFile(file, range) },
  ];

  /** Der ganze Linktext um die angeklickte Stelle, auch wenn er teils anders formatiert ist. */
  function linkRange(anchor: Element) {
    const $pos = editor.state.doc.resolve(editor.view.posAtDOM(anchor, 0));
    const href = anchor.getAttribute("href");
    const runs: { from: number; to: number }[] = [];
    let pos = $pos.start();
    $pos.parent.forEach((child) => {
      const next = pos + child.nodeSize;
      if (child.marks.some((m) => m.type.name === "link" && m.attrs.href === href)) {
        const last = runs[runs.length - 1];
        if (last?.to === pos) last.to = next;
        else runs.push({ from: pos, to: next });
      }
      pos = next;
    });
    return runs.find((r) => r.from <= $pos.pos && $pos.pos < r.to) ?? { from: $pos.pos, to: $pos.pos };
  }

  function openLink(href: string, modifier: boolean, at: { x: number; y: number }) {
    if (!href) return true;
    if (/^(https?|mailto):/i.test(href)) {
      if (modifier) attempt(() => api.openUrl(href));
      else toast(t("{0}Klick öffnet {1}", keyLabel("Mod+"), href));
      return true;
    }
    const path = resolveLink(dirOf(session.path ?? ""), href);
    if (path === null || isExternal(href)) toast(t("Dieser Link wird nicht geöffnet."));
    else if (entry(path)) openNote(path);
    // Archive werden nicht einfach geöffnet: erst wählen.
    else if (isArchive(path))
      menu(at.x, at.y, [{ label: t("Herunterladen …"), run: () => downloadFile(path) }, { label: t("Entpacken …"), run: () => extractFile(path) }]);
    else openFile(path);
    return true;
  }

  async function openWiki(target: string) {
    const name = target.split(/[|#]/)[0].trim();
    const found = listing.notes.find((n) => n.title.toLowerCase() === name.toLowerCase() || n.path.toLowerCase() === `${name.toLowerCase()}.md`);
    if (found) return openNote(found.path);
    if (await confirmBox(t("Notiz anlegen?"), t("„{0}“ gibt es noch nicht.", name), t("Anlegen")))
      await attempt(async () => openNote(await api.create(dirOf(session.path ?? ""), name, "")));
  }

  // ---------------------------------------------------------- Quelltext

  /**
   * Geteilte Ansicht: links der Quelltext, rechts derselbe Editor wie sonst, samt Werkzeugleiste.
   * Änderungen auf einer Seite erscheinen auf der anderen.
   */
  function openSource(text: string) {
    source?.destroy();
    const left = h("div", { class: "source-code" });
    editorElement.classList.add("preview");
    sourcePane.replaceChildren(left, editorElement);
    const dark = getComputedStyle(document.documentElement).colorScheme.includes("dark") &&
      (document.documentElement.dataset.theme === "dark" || matchMedia("(prefers-color-scheme: dark)").matches);
    const crlf = text.includes("\r\n");
    const normalized = text.replace(/\r\n?/g, "\n");
    /** Links wurde getippt, rechts noch nicht nachgezogen. */
    let stale = true;
    /** Die Änderung im Quelltext kommt von rechts und darf nicht zurückwirken. */
    let pushing = false;
    const flush = () => {
      later.cancel();
      if (!stale) return;
      stale = false;
      const loaded = loadMarkdown(source!.text, editor.schema);
      ctx = loaded.ctx;
      setDocument(editor, loaded.doc);
      tools.update();
      scroll.follow();
    };
    const later = debounce(flush, 250);
    const code = sourceEditor(left, text, dark, (value) => {
      if (pushing) return;
      source!.text = value === normalized ? text : crlf ? value.replace(/\n/g, "\r\n") : value;
      stale = true;
      edited();
      later();
    });
    const push = () => {
      const next = saveMarkdown(editor.state.doc, ctx!);
      const value = next.replace(/\r\n?/g, "\n");
      const old = code.state.doc.toString();
      source!.text = next;
      if (value === old) return;
      // Nur die geänderte Stelle ersetzen, damit Schreibmarke und Ansicht links stehen bleiben.
      let from = 0;
      while (from < old.length && old[from] === value[from]) from++;
      let end = 0;
      while (end < old.length - from && end < value.length - from && old[old.length - 1 - end] === value[value.length - 1 - end]) end++;
      pushing = true;
      code.dispatch({ changes: { from, to: old.length - end, insert: value.slice(from, value.length - end) } });
      pushing = false;
    };
    const scroll = syncScroll(left, code, editorElement, editor);
    // Wer nach rechts wechselt, muss dort den neuesten Stand vorfinden.
    code.contentDOM.addEventListener("blur", flush);
    source = {
      text, push, flush,
      destroy: () => {
        later.cancel();
        code.contentDOM.removeEventListener("blur", flush);
        scroll.destroy();
        code.destroy();
        editorElement.classList.remove("preview");
        page.append(editorElement);
      },
    };
    flush();
  }

  function toggleSource() {
    if (!session.path) return;
    const on = !source;
    find.close();
    if (on) openSource(saveMarkdown(editor.state.doc, ctx!));
    else {
      const loaded = loadMarkdown(source!.text, editor.schema);
      source!.destroy();
      source = null;
      ctx = loaded.ctx;
      setDocument(editor, loaded.doc);
    }
    sourcePane.hidden = !on;
    page.hidden = on;
    content.classList.toggle("splitting", on);
    sourceButton.classList.toggle("on", on);
    tools.update();
  }

  // ---------------------------------------------------------- Verlauf

  async function showHistory(path: string) {
    await attempt(async () => {
      await openNote(path);
      await session.save();
      const versions = await api.history(path);
      if (!versions.length) return toast(t("Noch keine früheren Fassungen vorhanden."));
      const preview = h("pre", { class: "history-text" });
      let selected: string | null = null;
      const restoreButton = h("button", { class: "primary", disabled: true }, t("Diese Fassung wiederherstellen"));
      await dialog<void>((close) => {
        restoreButton.onclick = () => attempt(async () => {
          const note = await api.read(path);
          await api.snapshot(path, note.content);
          await api.save(path, selected!, note.hash);
          await session.externalChange();
          await refresh();
          close();
        });
        return [
          h("h2", {}, t("Versionsverlauf")),
          h("div", { class: "history" },
            h("div", { class: "choices" }, ...versions.map((v) =>
              h("button", { onclick: () => attempt(async () => {
                selected = await api.historyRead(path, v.id);
                preview.textContent = selected;
                restoreButton.disabled = false;
              }) }, new Date(v.time).toLocaleString(locale)))),
            preview),
          h("footer", {}, h("button", { onclick: () => close() }, t("Schließen")), restoreButton),
        ];
      }, "wide");
    });
  }

  // ---------------------------------------------------------- Import

  async function importFiles() {
    await attempt(async () => {
      const chosen = await api.chooseImport();
      if (!chosen.length) return;
      const [{ readSource, oneNoteNotes }, { toMarkdown }] = await Promise.all([import("../import/sources"), import("../import/convert")]);
      const base = targetFolder();
      let first = "";
      let done = 0;
      const problems: string[] = [];
      for (const file of chosen) {
        try {
          toast(t("Lese {0} …", file.name));
          if (/\.zip$/i.test(file.name) && file.unzip) {
            const [, imported] = await file.unzip(base);
            first ||= imported[0] ?? "";
            done += imported.length;
            continue;
          }
          const notes = /\.(one|onepkg)$/i.test(file.name) && file.onenote
            ? oneNoteNotes(await file.onenote())
            : await readSource(file.name, await file.read(), file.sibling);
          // Viele Notizen (Evernote) kommen in einen eigenen Ordner.
          const folder = notes.length > 1 ? await api.createFolder(base, t("Import {0}", file.name.replace(/\.[^.]+$/, ""))) : base;
          const sections = new Set(notes.map((n) => n.section).filter(Boolean));
          const subfolders = new Map<string, string>();
          if (sections.size > 1) for (const name of sections) subfolders.set(name!, await api.createFolder(folder, name!));
          for (const [i, note] of notes.entries()) {
            if (notes.length > 1) toast(t("Importiere {0} von {1} …", i + 1, notes.length));
            const path = await api.create(subfolders.get(note.section ?? "") ?? folder, note.title, "");
            try {
              const empty = await api.read(path);
              const markdown = await toMarkdown(note, editor.schema, (r) => api.attach(path, r.name, r.bytes));
              await api.save(path, markdown, empty.hash);
              first ||= path;
              done++;
            } catch (e) {
              await api.trash(path);
              problems.push(`${note.title}: ${e}`);
            }
          }
        } catch (e) {
          problems.push(`${file.name}: ${e instanceof Error ? e.message : e}`);
        }
      }
      view = { kind: base ? "folder" : "all", path: base } as View;
      search.value = "";
      hits = null;
      await refresh();
      if (first) await openNote(first);
      if (problems.length)
        await dialog<void>((close) => [
          h("h2", {}, t("{0} Notiz(en) importiert, {1} nicht", done, problems.length)),
          h("div", { class: "choices" }, ...problems.map((p) => h("p", {}, p))),
          h("footer", {}, h("button", { class: "primary", onclick: () => close() }, "OK")),
        ]);
      else toast(t("{0} {1} importiert", done, done === 1 ? t("Notiz") : t("Notizen")));
    });
  }

  // ---------------------------------------------------------- Web-Clips

  const CLIP_FOLDER = "Web-Clips";
  const brokenClips = new Set<string>();
  let clipping = false;

  async function takeClips() {
    if (!ready || !settings.webClipper || clipping) return;
    clipping = true;
    try {
      const names = (await api.clips()).filter((n) => !brokenClips.has(n));
      if (!names.length) return;
      const [{ readClip }, { toMarkdown }] = await Promise.all([import("../import/sources"), import("../import/convert")]);
      for (const name of names) {
        let path = "";
        try {
          const note = await readClip(await api.clipRead(name));
          if (!note) continue;
          const folder = listing.folders.includes(CLIP_FOLDER) ? CLIP_FOLDER : await api.createFolder("", CLIP_FOLDER);
          path = await api.create(folder, note.title, "");
          const empty = await api.read(path);
          await api.save(path, await toMarkdown(note, editor.schema, (r) => api.attach(path, r.name, r.bytes)), empty.hash);
          await api.clipDone(name);
          meta.recent = [path, ...meta.recent].slice(0, 500);
          await saveMeta();
          await refresh();
          toast(t("Web-Clip übernommen: {0}", titleOf(path)));
        } catch (e) {
          // Die Datei bleibt liegen; bis zum nächsten Start kein neuer Versuch.
          brokenClips.add(name);
          if (path) await api.trash(path).catch(() => {});
          report(e);
        }
      }
    } catch (e) {
      report(e);
    } finally {
      clipping = false;
    }
  }

  // ---------------------------------------------------------- Export und Druck

  const imageLoader = (path: string) => async (src: string) => {
    const target = resolveLink(dirOf(path), src);
    if (target === null) return null;
    try {
      const bytes = await api.readBytes(target);
      if (!bytes.length) return null;
      return await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(new Blob([bytes as BlobPart], { type: mimeOf(target) }));
      });
    } catch {
      return null;
    }
  };

  async function documentOf(path: string) {
    if (path === session.path) await session.save();
    const text = (await api.read(path)).content;
    return { text, doc: loadMarkdown(text, editor.schema).doc };
  }

  async function printNote(path: string) {
    await attempt(async () => {
      const { doc } = await documentOf(path);
      const [{ toPdf }, { printDialog }] = await Promise.all([import("../export/pdf"), import("../export/print")]);
      await printDialog(titleOf(path), (settings) => toPdf(doc, titleOf(path), imageLoader(path), settings));
    });
  }

  /** Markdown samt aller verlinkten Anhänge in den Zielordner schreiben. */
  async function writeMarkdown(path: string, relative: string) {
    const { text, doc } = await documentOf(path);
    await api.exportInto(relative, new TextEncoder().encode(text));
    const targets = new Set<string>();
    doc.descendants((n) => {
      if (n.type.name === "image") targets.add(n.attrs.src);
      for (const m of n.marks) if (m.type.name === "link") targets.add(m.attrs.href);
    });
    for (const target of targets) {
      if (isExternal(target)) continue;
      const from = resolveLink(dirOf(path), target);
      const to = resolveLink(dirOf(relative), target);
      // Anhänge außerhalb des Exportordners werden nicht mitkopiert.
      if (from === null || to === null || /\.(md|markdown)$/i.test(from)) continue;
      try {
        await api.exportCopy(from, to);
      } catch {
        // fehlende Anhänge überspringen
      }
    }
  }

  /** Anhänge ab dieser Größe liegen neben der HTML-Datei; eingebettet würde der Export hängen. */
  const EMBED_LIMIT = 10 * 1024 * 1024;

  /** Angehängte Dateien einer Notiz, die zu groß zum Einbetten sind. */
  async function largeAttachments(path: string, doc: PMNode) {
    const hrefs = new Set<string>();
    doc.descendants((n) => {
      for (const m of n.marks) if (m.type.name === "link") hrefs.add(m.attrs.href);
    });
    const large = new Map<string, string>(); // Link → Datei im Notizordner
    for (const href of hrefs) {
      if (isExternal(href) || href.startsWith("#") || /\.(md|markdown)(#.*)?$/i.test(href)) continue;
      const target = resolveLink(dirOf(path), href);
      if (target === null) continue;
      try {
        if ((await api.fileSize(target)) > EMBED_LIMIT) large.set(href, target);
      } catch {
        // fehlende Anhänge überspringen
      }
    }
    return large;
  }

  /** HTML in den Exportordner schreiben, große Anhänge in einen Ordner daneben. */
  async function writeHtml(path: string, relative: string, doc: PMNode, large: Map<string, string>) {
    const folder = `${baseName(relative).replace(/\.html$/i, "")}-files`;
    const names = new Map<string, string>(); // Datei → Name im Ordner daneben
    for (const target of large.values()) {
      if (names.has(target)) continue;
      let name = baseName(target);
      for (let i = 2; [...names.values()].includes(name); i++) name = `${i}-${baseName(target)}`;
      names.set(target, name);
      await api.exportCopy(target, `${dirOf(relative) ? `${dirOf(relative)}/` : ""}${folder}/${name}`);
    }
    const file = imageLoader(path);
    const html = await toHtml(doc, titleOf(path), file, async (href) => {
      const target = large.get(href);
      return target ? `${encodeURIComponent(folder)}/${encodeURIComponent(names.get(target)!)}` : file(href);
    });
    await api.exportInto(relative, new TextEncoder().encode(html));
  }

  async function render_(path: string) {
    const { doc } = await documentOf(path);
    const [{ toPdf }, { DEFAULT_PDF }] = await Promise.all([import("../export/pdf"), import("../export/pdfdoc")]);
    return toPdf(doc, titleOf(path), imageLoader(path), DEFAULT_PDF);
  }

  async function exportNote(path: string, format: "html" | "md") {
    await attempt(async () => {
      if (format === "html") {
        const { doc } = await documentOf(path);
        const large = await largeAttachments(path, doc);
        if (!large.size) {
          toast(t("Exportiere …"));
          const html = await toHtml(doc, titleOf(path), imageLoader(path));
          if (await api.exportFile(`${titleOf(path)}.html`, new TextEncoder().encode(html))) toast(t("HTML gespeichert"));
          return;
        }
        const dir = await api.chooseExportDir(titleOf(path));
        if (!dir) return;
        toast(t("Exportiere …"));
        await writeHtml(path, `${titleOf(path)}.html`, doc, large);
        toast(t("Exportiert nach {0}", dir));
        return;
      }
      // Mit Anhängen entsteht ein Ordner, sonst eine einzelne Datei.
      const { text } = await documentOf(path);
      if (!/\]\(<?attachments\/|src="attachments\//.test(text)) {
        if (await api.exportFile(`${titleOf(path)}.md`, new TextEncoder().encode(text))) toast(t("Markdown gespeichert"));
        return;
      }
      const dir = await api.chooseExportDir(titleOf(path));
      if (dir) (await writeMarkdown(path, baseName(path)), toast(t("Exportiert nach {0}", dir)));
    });
  }

  /** Notizen samt Anhängen als eine ZIP-Datei; Pfade darin relativ zu `base`. */
  async function exportZip(paths: string[], name: string, base: string) {
    if (!paths.length) return toast(t("Der Ordner enthält keine Notizen."));
    if (encrypted && !(await confirmBox(t("Unverschlüsselt exportieren?"), t("Die ZIP-Datei ist nicht verschlüsselt: Jeder, der sie hat, kann die Notizen lesen."), t("Exportieren")))) return;
    await attempt(async () => {
      await session.save();
      toast(t("Exportiere …"));
      const inZip = (path: string) => (base ? path.slice(base.length + 1) : path);
      const texts: [string, string][] = [];
      const files = new Map<string, string>(); // Name in der ZIP-Datei → Datei
      const outside = new Map<string, string>(); // Anhänge von außerhalb → neuer Platz
      for (const path of paths) {
        const content = (await api.read(path)).content;
        const doc = loadMarkdown(content, editor.schema).doc;
        const targets = new Set<string>();
        doc.descendants((n) => {
          if (n.type.name === "image") targets.add(n.attrs.src);
          for (const m of n.marks) if (m.type.name === "link") targets.add(m.attrs.href);
        });
        for (const href of targets) {
          if (isExternal(href) || href.startsWith("#")) continue;
          const source = resolveLink(dirOf(path), href);
          if (source === null || /\.(md|markdown)$/i.test(source)) continue;
          try {
            await api.fileSize(source);
          } catch {
            continue; // fehlende Anhänge überspringen
          }
          if (base && !source.startsWith(`${base}/`)) {
            if (!outside.has(source)) outside.set(source, `${base}/attachments/extern/${outside.size + 1}-${baseName(source)}`);
            files.set(inZip(outside.get(source)!), source);
          } else files.set(inZip(source), source);
        }
        texts.push([inZip(path), rewriteLinks(content, dirOf(path), dirOf(path), (target) => outside.get(target) ?? target)]);
      }
      if (await api.exportZip(`${name}.zip`, texts, [...files])) toast(t("ZIP gespeichert"));
    });
  }

  async function exportFolder(folder: string, format: "pdf" | "html" | "md") {
    const notes = listing.notes.filter((n) => inFolder(n.path, folder));
    if (!notes.length) return toast(t("Der Ordner enthält keine Notizen."));
    await exportNotes(notes, format, folder);
  }

  /** Alle in einen gewählten Ordner; Pfade relativ zu `base`. */
  async function exportNotes(notes: Entry[], format: "pdf" | "html" | "md", base = "") {
    await attempt(async () => {
      const dir = await api.chooseExportDir(`${baseName(base) || t("Notizen")} – Export`);
      if (!dir) return;
      let failed = 0;
      for (const [i, n] of notes.entries()) {
        toast(t("Exportiere {0} von {1} …", i + 1, notes.length));
        const relative = base ? n.path.slice(base.length + 1) : n.path;
        try {
          if (format === "md") await writeMarkdown(n.path, relative);
          else if (format === "pdf") await api.exportInto(relative.replace(/\.(md|markdown)$/i, ".pdf"), await render_(n.path));
          else {
            const { doc } = await documentOf(n.path);
            await writeHtml(n.path, relative.replace(/\.(md|markdown)$/i, ".html"), doc, await largeAttachments(n.path, doc));
          }
        } catch {
          failed++;
        }
      }
      toast(failed ? t("Fertig, {0} Notiz(en) fehlgeschlagen: {1}", failed, dir) : t("Exportiert nach {0}", dir));
    });
  }

  // ---------------------------------------------------------- Einstellungen, Palette, Tasten

  const settings = { theme: "system", zoom: 100, uiScale: 100, hidden: [] as string[], spellcheck: true, font: "system", iconColor: "", toolbarHidden: [] as string[], textWidth: 0, lockMinutes: 15, sort: "date", compact: false, sidebar: true, column: true, listWidth: 0, sidebarWidth: 0, webClipper: false, ...JSON.parse(localStorage.getItem("ui") ?? "{}") };
  let windowTheme = "";
  let iconColor: string | null = null; // beim Start immer setzen
  function applySettings() {
    localStorage.setItem("ui", JSON.stringify(settings));
    if (settings.theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.setProperty("--zoom", String(settings.zoom / 100));
    document.documentElement.style.setProperty("--ui", String(settings.uiScale / 100));
    // Auch die Titelleiste des Fensters soll zum Design passen.
    if (settings.theme !== windowTheme) api.setTheme((windowTheme = settings.theme)).catch(report);
    if (isMac && settings.iconColor !== iconColor) setIconColor((iconColor = settings.iconColor)).catch(report);
    tools.setHidden(settings.toolbarHidden);
    sidebar.hidden = !settings.sidebar;
    column.hidden = !settings.column;
    splitter.hidden = !settings.column;
    sidebarSplitter.hidden = !settings.sidebar;
    editorElement.spellcheck = title.spellcheck = settings.spellcheck;
    page.dataset.font = settings.font;
    page.style.setProperty("--text-width", settings.textWidth ? `${settings.textWidth}px` : "none");
    list.classList.toggle("compact", settings.compact);
    // 0 = Voreinstellung aus dem Stylesheet
    sidebar.style.width = settings.sidebarWidth ? `${settings.sidebarWidth}px` : "";
    column.style.width = settings.listWidth ? `${settings.listWidth}px` : "";
  }

  /** Die Notiz daneben behält immer genug Platz. */
  function resizable(handle: HTMLElement, panel: HTMLElement, key: "sidebarWidth" | "listWidth", min: number) {
    const resize = (width: number) => {
      const others = panel === sidebar ? column.getBoundingClientRect().width : panel.getBoundingClientRect().left;
      settings[key] = Math.round(Math.max(min, Math.min(width, window.innerWidth - others - 320)));
      applySettings();
    };
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const offset = e.clientX - panel.getBoundingClientRect().width;
      const move = (m: PointerEvent) => resize(m.clientX - offset);
      handle.classList.add("dragging");
      handle.addEventListener("pointermove", move);
      handle.addEventListener("lostpointercapture", () => {
        handle.removeEventListener("pointermove", move);
        handle.classList.remove("dragging");
      }, { once: true });
    });
    handle.addEventListener("dblclick", () => ((settings[key] = 0), applySettings()));
    handle.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      resize(panel.getBoundingClientRect().width + (e.key === "ArrowRight" ? 20 : -20));
    });
  }
  resizable(sidebarSplitter, sidebar, "sidebarWidth", 150);
  resizable(splitter, column, "listWidth", 160);
  const change = (patch: Partial<typeof settings>) => (Object.assign(settings, patch), applySettings());
  const zoom = (delta: number) => change({ zoom: Math.min(200, Math.max(70, delta ? settings.zoom + delta : 100)) });

  async function switchVault() {
    await attempt(async () => {
      autosave.cancel();
      await session.close();
      if (await api.chooseVault()) location.reload();
    });
  }
  /** Lokale Zeit als Teil des Dateinamens: 2027-01-31_1405 */
  const stamp = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace("T", "_").replace(":", "");
  };

  let backingUp: Promise<string> | null = null;
  /** Läuft schon eine Sicherung, bekommt auch der zweite Aufruf deren Ergebnis. */
  function runBackup() {
    backingUp ??= (async () => {
      await session.save();
      const file = await api.backup(stamp(), meta.backups ?? 10);
      meta.lastBackup = Date.now();
      await saveMeta();
      return file;
    })().finally(() => (backingUp = null));
    return backingUp;
  }

  async function backupNow(announce = true) {
    await attempt(async () => {
      const file = await runBackup();
      if (announce) toast(t("Gesichert: {0}", file));
    });
  }

  /** Housekeeping: Anhänge, die keine Notiz mehr erwähnt, nach Rückfrage in den Papierkorb. */
  async function tidyAttachments() {
    await attempt(async () => {
      await session.save();
      const unused = await api.unusedAttachments();
      if (!unused.files.length) return toast(t("Keine unbenutzten Anhänge gefunden."));
      const size = sizeText(unused.bytes);
      if (!(await confirmBox(t("Anhänge aufräumen?"), t("{0} Datei(en) mit {1} werden in keiner Notiz verwendet. Sie kommen in den Papierkorb und lassen sich von dort wiederherstellen.", unused.files.length, size), t("In den Papierkorb")))) return;
      const moved = await api.trashUnused(unused.files);
      await refresh();
      toast(t("{0} Datei(en) in den Papierkorb gelegt", moved));
    });
  }

  async function restoreBackup() {
    const ok = await confirmBox(t("Sicherung wiederherstellen?"),
      t("Alle Notizen bekommen den Stand der gewählten Sicherung. Der jetzige Stand wird in einen Ordner neben dem Notizordner verschoben."),
      t("Sicherung wählen …"));
    if (!ok) return;
    await attempt(async () => {
      autosave.cancel();
      await session.close();
      const aside = await api.restoreBackup(stamp());
      if (aside) await confirmBox(t("Wiederhergestellt"), t("Der bisherige Stand liegt hier: {0}", aside), t("Fertig"));
      location.reload();
    });
  }

  /** Fällige Sicherung und Papierkorb: beim Öffnen und danach stündlich. */
  async function maintain() {
    if (!ready) return;
    await attempt(async () => {
      await api.setHistoryLimit(meta.versions ?? 50);
      if (meta.trashDays && (await api.purgeTrash(meta.trashDays))) await refresh();
    });
    const days = meta.backup === "daily" ? 1 : meta.backup === "weekly" ? 7 : 0;
    if (days && Date.now() - (meta.lastBackup ?? 0) > days * 86_400_000) await backupNow(false);
  }
  setInterval(maintain, 3_600_000);

  // ---------------------------------------------------------- Verschlüsselung

  let working = false;

  /** Speichern, Schlüssel verwerfen und neu laden: so bleibt nichts Lesbares im Speicher. */
  async function lockNow() {
    if (!ready || !encrypted || working) return;
    working = true;
    await attempt(async () => {
      autosave.cancel();
      await session.flush();
      await api.lock();
      location.reload();
    });
    working = false;
  }
  let active = Date.now();
  for (const type of ["keydown", "pointerdown", "pointermove", "wheel"]) addEventListener(type, () => (active = Date.now()), { capture: true, passive: true });
  // Nach der Uhr gerechnet, damit auch der Ruhezustand zählt.
  setInterval(() => settings.lockMinutes && Date.now() - active > settings.lockMinutes * 60_000 && lockNow(), 10_000);

  /** Schreibt alle Dateien um und lädt danach neu, auch nach einem Fehler. */
  async function convert(text: string, job: () => Promise<string[]>) {
    working = true;
    let done = () => {};
    try {
      autosave.cancel();
      await session.close();
      done = busy(text);
      const lines = await job();
      done();
      await notice(t("Fertig"), ...lines);
    } catch (e) {
      done();
      await notice(t("Das hat nicht geklappt"), String(e instanceof Error ? e.message : e));
    }
    location.reload();
  }

  async function enableEncryption() {
    const entered = await newPassword(false);
    if (!entered) return;
    await convert(t("Sichern und verschlüsseln …"), async () => {
      const result = await api.enableEncryption(entered.password, stamp());
      // Ein leerer Ordner hat nichts, was in der Sicherung offen liegen könnte.
      if (!result.files && !result.other) return [t("Die Verschlüsselung ist eingeschaltet. Bitte entsperre gleich einmal mit deinem Passwort.")];
      return [
        t("{0} Dateien wurden verschlüsselt. Bitte entsperre gleich einmal mit deinem Passwort.", result.files),
        t("Vorher wurde eine UNVERSCHLÜSSELTE Sicherung angelegt: {0}", result.backup),
        t("Wenn alles passt, lösche sie und ältere Sicherungen. Sonst liegen deine Notizen dort weiterhin lesbar."),
        ...(result.other ? [t("{0} andere Dateien im Ordner gehören zu keiner Notiz und bleiben unverschlüsselt.", result.other)] : []),
      ];
    });
  }

  /** Fragt, bis man sich entschieden hat; wer beim Passwort abbricht, wird beim nächsten Start wieder gefragt. */
  async function firstStart() {
    const ASKED = "verschluesselung-gefragt";
    if (encrypted) return localStorage.setItem(ASKED, "1");
    if (localStorage.getItem(ASKED)) return;
    const wanted = await offerEncryption();
    if (wanted) await enableEncryption();
    else if (wanted === false) localStorage.setItem(ASKED, "1");
  }

  async function disableEncryption() {
    const password = await currentPassword();
    if (!password) return;
    await convert(t("Entschlüsseln …"), async () => [t("{0} Dateien sind wieder lesbar gespeichert.", await api.disableEncryption(password))]);
  }

  async function changePassword() {
    const entered = await newPassword(true);
    if (!entered) return;
    await attempt(async () => {
      await api.changePassword(entered.old, entered.password);
      toast(t("Das Passwort wurde geändert."));
    });
  }

  const openSettings = () =>
    settingsDialog({
      encrypted: () => encrypted,
      lockNow,
      enableEncryption,
      disableEncryption,
      changePassword,
      settings,
      change: (patch) => {
        change(patch);
        // Eine ausgeblendete Ansicht soll nicht offen bleiben.
        if (patch.hidden?.includes(view.kind === "tag" ? "tags" : view.kind)) setView({ kind: "all" });
        else (renderNav(), renderList());
      },
      meta: () => meta,
      changeMeta: async (patch) => {
        Object.assign(meta, patch);
        await saveMeta();
        await maintain();
      },
      folder: () => root,
      chooseFolder: switchVault,
      noteFolders: () => [...(rootShown() ? [["", rootName()] as [string, string]] : []), ...listing.folders.filter((f) => !inFolder(f, ARCHIVE) && f !== TEMPLATE_DIR).map((f): [string, string] => [f, f.replaceAll("/", " / ")])],
      templates: () => allTemplates().map((t): [string, string] => [t.key, t.name]),
      manageTemplates,
      backupNow: runBackup,
      restoreBackup,
      tidyAttachments,
    });
  settingsButton.onclick = openSettings;

  function commands() {
    const path = session.path;
    return [
      { label: t("Neue Notiz"), hint: keyLabel("Mod+N"), run: () => newNote() },
      ...allTemplates().map((item) => ({ label: t("Neue Notiz: {0}", item.name), run: () => fromTemplate(item) })),
      { label: t("Vorlagen verwalten …"), run: manageTemplates },
      { label: t("Neuer Ordner"), run: () => newFolder(targetFolder()) },
      { label: t("Importieren (ZIP, PDF, HTML, OneNote, Evernote) …"), run: importFiles },
      { label: t("Alle Notizen durchsuchen"), hint: keyLabel("Mod+Shift+F"), run: () => focusSearch() },
      ...(path ? noteMenu(path).filter((c): c is MenuItem => !!c && !c.separator && !c.swatches) : []),
      ...(path ? [
        { label: t("In der Notiz suchen"), hint: keyLabel("Mod+F"), run: () => find.open(false) },
        { label: t("Suchen und ersetzen"), hint: keyLabel("Mod+Alt+F"), run: () => find.open(true) },
        { label: t("Markdown-Quelltext ein/aus"), hint: keyLabel("Mod+/"), run: toggleSource },
        { label: t("Inhaltsverzeichnis"), run: outline },
      ] : []),
      { label: t("Seitenleiste ein/aus"), hint: keyLabel("Mod+\\"), run: () => change({ sidebar: !settings.sidebar }) },
      { label: t("Notizliste ein/aus"), hint: keyLabel("Mod+Shift+L"), run: () => change({ column: !settings.column }) },
      { label: t("Design: Dunkel"), run: () => change({ theme: "dark" }) },
      { label: t("Design: Hell"), run: () => change({ theme: "light" }) },
      { label: t("Design: wie System"), run: () => change({ theme: "system" }) },
      { label: t("Größer"), hint: keyLabel("Mod++"), run: () => zoom(10) },
      { label: t("Kleiner"), hint: keyLabel("Mod+-"), run: () => zoom(-10) },
      { label: t("Ganzen Notizordner exportieren (PDF)"), run: () => exportFolder("", "pdf") },
      { label: t("Ganzen Notizordner exportieren (HTML)"), run: () => exportFolder("", "html") },
      { label: t("Ganzen Notizordner exportieren (Markdown)"), run: () => exportFolder("", "md") },
      { label: t("Ganzen Notizordner exportieren (ZIP)"), run: () => exportZip(listing.notes.map((n) => n.path), t("Notizen"), "") },
      ...(encrypted ? [{ label: t("Jetzt sperren"), hint: keyLabel("Mod+Shift+K"), run: lockNow }] : []),
      { label: t("Einstellungen …"), hint: keyLabel("Mod+,"), run: openSettings },
      { label: t("Über {0}", "NellyNotes"), run: () => aboutDialog() },
      { label: t("Notizordner wechseln …"), run: switchVault },
      ...listing.notes.map((n) => ({ label: n.title, detail: dirOf(n.path), run: () => openNote(n.path) })),
    ];
  }

  function outline() {
    const headings: { text: string; level: number; pos: number }[] = [];
    editor.state.doc.descendants((n, pos) => void (n.type.name === "heading" && headings.push({ text: n.textContent, level: n.attrs.level, pos })));
    if (!headings.length) return toast(t("Diese Notiz hat keine Überschriften."));
    palette(t("Zu Überschrift springen"), () => headings.map((x) => ({
      label: "\u2003".repeat(x.level - 1) + x.text,
      run: () => {
        editor.chain().focus().setTextSelection(x.pos + 1).run();
        (editor.view.nodeDOM(x.pos) as HTMLElement | null)?.scrollIntoView({ block: "start" });
      },
    })));
  }

  function focusSearch() {
    change({ column: true });
    search.focus();
    search.select();
  }

  addEventListener("keydown", (e) => {
    // Am Mac nur ⌘: die Ctrl-Tasten gehören dort dem Schreiben.
    if (!(isMac ? e.metaKey : e.metaKey || e.ctrlKey) || document.querySelector("dialog[open]")) return;
    const key = e.key.toLowerCase();
    const code = e.code;
    let run: (() => unknown) | null = null;
    if (key === "n" && !e.shiftKey) run = () => newNote();
    else if (key === "k" && !e.shiftKey) run = () => palette(t("Befehl oder Notiz …"), commands);
    else if (key === "f" && e.shiftKey) run = focusSearch;
    else if (key === "k" && e.shiftKey && encrypted) run = lockNow;
    else if (code === "KeyF" && e.altKey) run = () => session.path && !source && find.open(true);
    else if (key === "f" && !source && session.path) run = () => find.open(false);
    else if (key === "p") run = () => session.path && printNote(session.path);
    else if (key === "s" && !e.shiftKey) run = () => attempt(async () => (await session.save(), await refresh()));
    else if (key === ",") run = openSettings;
    else if (key === "/") run = toggleSource;
    else if (code === "Backslash" || key === "\\") run = () => change({ sidebar: !settings.sidebar });
    else if (key === "l" && e.shiftKey) run = () => change({ column: !settings.column });
    else if (key === "+" || key === "=") run = () => zoom(10);
    else if (key === "-") run = () => zoom(-10);
    else if (key === "0" && !e.altKey) run = () => zoom(0);
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  }, true);

  more.onclick = () => session.path && menuBelow(more, noteMenu(session.path));
  star.onclick = () => session.path && toggleFavorite(session.path);
  sourceButton.onclick = toggleSource;
  title.addEventListener("change", rename);
  title.addEventListener("keydown", (e) => {
    if (e.key === "Enter") (e.preventDefault(), editor.commands.focus("start"));
    if (e.key === "Escape") (session.path && (title.value = titleOf(session.path)), editor.commands.focus());
  });
  // Klick unterhalb des Textes: dort weiterschreiben, auch nach Tabelle oder Codeblock.
  page.addEventListener("mousedown", (e) => {
    if (e.target !== page && e.target !== editorElement) return;
    if (e.clientY < editor.view.dom.getBoundingClientRect().bottom) return;
    e.preventDefault();
    const last = editor.state.doc.lastChild!;
    if (last.type.name !== "paragraph") editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph" });
    editor.commands.focus("end");
  });
  search.addEventListener("input", debounce(runSearch, 180));
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape") (search.value = "", (hits = null), renderList());
    if (e.key === "Enter" && hits?.[0]) openNote(hits[0].path);
  });
  list.addEventListener("scroll", () => {
    if (list.scrollTop + list.clientHeight > list.scrollHeight - 200 && limit < listing.notes.length) {
      limit += PAGE;
      const top = list.scrollTop;
      renderList();
      list.scrollTop = top;
    }
  });
  list.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selected.size) return clearSelection();
    if (e.key.toLowerCase() === "a" && (isMac ? e.metaKey : e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      for (const n of visible().slice(0, limit)) selected.add(n.path);
      return renderList();
    }
    // Entf in der Liste; auf dem Mac auch die Löschtaste (⌫), MacBooks haben nur diese.
    if (e.key === "Delete" || (isMac && e.key === "Backspace")) {
      const path = (e.target as Element).closest<HTMLElement>("[role=option][data-path]")?.dataset.path;
      if (!path) return;
      e.preventDefault();
      // Gedrückt gehaltene Tasten löschen nicht Notiz um Notiz.
      if (!e.repeat) trashMarked(selected.size ? [...selected] : [path]);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    step(e.key === "ArrowDown" ? 1 : -1, e.shiftKey);
  });
  // Dateien neben den Editor gezogen dürfen das Fenster nicht wegnavigieren.
  addEventListener("dragover", (e) => e.dataTransfer?.types.includes("Files") && e.preventDefault());
  addEventListener("drop", (e) => {
    if (!e.dataTransfer?.types.includes("Files") || e.defaultPrevented) return;
    e.preventDefault();
    if (!content.hidden) insertFiles([...e.dataTransfer.files]);
  });

  // ---------------------------------------------------------- Start

  async function loadVault() {
    meta = { favorites: [], recent: [], colors: {}, mains: [], ...((await api.getMeta()) ?? {}) };
    collapsed.clear();
    for (const folder of meta.collapsed ?? []) collapsed.add(folder);
    view = { kind: "all" };
    hits = null;
    search.value = "";
    await refresh();
    void maintain();
    const last = meta.recent.find((p) => entry(p)) ?? visible()[0]?.path;
    if (last) await openNote(last);
  }

  applySettings();
  content.hidden = true;
  // Vor dem Sperrbildschirm anmelden, damit sich das Fenster auch dort schließen lässt.
  api.onAbout(() => void (document.querySelector("dialog[open]") || aboutDialog()));
  api.onChange(debounce(() => ready && attempt(async () => (await session.externalChange(), await refresh())), 250));
  api.onClose(() => session.flush());
  const opened = await api.openDefault();
  root = opened.path;
  if (opened.locked) {
    const added = await lockScreen(root, (password) => api.unlock(password), switchVault);
    if (added) toast(t("{0} neue Dateien wurden verschlüsselt.", added));
  }
  encrypted = await api.isEncrypted();
  ready = true;
  active = Date.now();
  await loadVault();
  await firstStart();
  addEventListener("blur", () => session.dirty && persist());
  setInterval(takeClips, 3000);
  addEventListener("focus", takeClips);
}
