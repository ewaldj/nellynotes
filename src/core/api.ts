// Einzige Schnittstelle zwischen Oberfläche und Rust.
import type { SortMode } from "./sort";
import { translateError } from "../i18n";
import { convertFileSrc, invoke as call, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

export interface Task { line: number; text: string; done: boolean; due: string | null }
export interface Entry { path: string; title: string; modified: number; preview: string; tags: string[]; links: string[]; tasks: Task[] }
export interface Listing { notes: Entry[]; folders: string[] }
export interface Hit { path: string; snippet: string; score: number }
export interface NoteData { content: string; hash: string }
export type SaveResult = { status: "saved"; hash: string } | { status: "conflict"; content: string | null; hash: string | null };
/** "original" ist leer bei aufgeräumten Anhängen; "files" sind mitgelöschte Anhänge. */
export interface TrashItem { id: string; original: string; deleted: number; files?: string[] }
export interface NoteSize { note: number; attachments: number; files: number }
export interface Unused { files: string[]; bytes: number }
export interface Version { id: string; time: number; size: number }
/** Eine Seite aus einer OneNote-Datei, im Kern gelesen. */
export interface OneNotePage { title: string; section: string; created: string; html: string; files: { id: string; name: string; data: string }[]; ink: boolean }
export interface ImportFile {
  name: string;
  read(): Promise<Uint8Array>;
  /** Datei neben der gewählten (z. B. Bilder einer gespeicherten Webseite). */
  sibling(path: string): Promise<Uint8Array | null>;
  /** Nur für .one und .onepkg. */
  onenote?(): Promise<OneNotePage[]>;
  /** Nur für .zip: Ordner anlegen; liefert ihn und die Notizen darin. */
  unzip?(parent: string): Promise<[string, string[]]>;
}
export interface Opened { path: string; locked: boolean }
export interface Encrypted { backup: string; files: number; other: number }
export interface Meta { favorites: string[]; recent: string[]; colors: Record<string, string>;
  /** Oberste Ordner, die neben dem Hauptordner stehen statt darunter. */
  mains: string[];
  /** Zugeklappte Ordner. */
  collapsed?: string[];
  /** Sortierung je Ordner; ohne Angabe gilt die Einstellung. */
  sort?: Record<string, SortMode>;
  /** Eigene Reihenfolge je Ordner (Pfade der Notizen). */
  order?: Record<string, string[]>;
  /** Eigener Name des Hauptordners. */
  rootName?: string;
  /** Der Hauptordner wurde gelöscht; er erscheint nur wieder, wenn Notizen direkt darin liegen. */
  rootGone?: boolean;
  /** Ordner für neue Notizen; ohne Angabe der gerade gewählte. */
  newFolder?: string | null;
  /** Vorlage für neue Notizen: Name einer mitgelieferten oder Pfad einer eigenen. */
  template?: string;
  /** Papierkorb nach so vielen Tagen leeren; ohne Angabe nie. */
  trashDays?: number;
  versions?: number;
  backup?: "" | "daily" | "weekly";
  lastBackup?: number;
  /** So viele Sicherungen bleiben erhalten. */
  backups?: number }

export interface Api {
  openDefault(): Promise<Opened>;
  chooseVault(): Promise<Opened | null>;
  isEncrypted(): Promise<boolean>;
  /** Liefert, wie viele neu dazugekommene Klartext-Dateien dabei verschlüsselt wurden. */
  unlock(password: string): Promise<number>;
  lock(): Promise<void>;
  enableEncryption(password: string, stamp: string): Promise<Encrypted>;
  disableEncryption(password: string): Promise<number>;
  changePassword(old: string, password: string): Promise<void>;
  list(): Promise<Listing>;
  /** Mit `folder` nur darunter; `skip` nimmt Ordner aus. */
  search(query: string, folder?: string, skip?: string[]): Promise<Hit[]>;
  read(path: string): Promise<NoteData>;
  save(path: string, content: string, base: string | null): Promise<SaveResult>;
  create(folder: string, title: string, content: string): Promise<string>;
  createFolder(parent: string, name: string): Promise<string>;
  relocate(path: string, folder: string, name: string): Promise<string>;
  /** Anhänge einer verschobenen Notiz mitnehmen; liefert alten und neuen Anhangsordner. */
  moveAttachments(from: string, to: string): Promise<[string, string] | null>;
  duplicate(path: string): Promise<string>;
  trash(path: string): Promise<void>;
  trashList(): Promise<TrashItem[]>;
  unusedAttachments(): Promise<Unused>;
  noteSize(path: string): Promise<NoteSize>;
  trashUnused(files: string[]): Promise<number>;
  restore(id: string): Promise<string>;
  deleteForever(id: string): Promise<void>;
  history(path: string): Promise<Version[]>;
  historyRead(path: string, id: string): Promise<string>;
  snapshot(path: string, content: string): Promise<void>;
  attach(note: string, name: string, data: Uint8Array): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  openAttachment(path: string, reveal?: boolean): Promise<string>;
  /** Kopie an einen gewählten Ort; `false` bei Abbruch. */
  saveAttachment(path: string): Promise<boolean>;
  extractAttachment(path: string): Promise<boolean>;
  renameAttachment(path: string, name: string): Promise<string>;
  /** Notizen, die auf die Datei verweisen. */
  attachmentUsers(path: string): Promise<string[]>;
  openUrl(url: string): Promise<void>;
  getMeta(): Promise<Meta | null>;
  setMeta(meta: Meta): Promise<void>;
  exportFile(name: string, data: Uint8Array): Promise<boolean>;
  chooseExportDir(name: string): Promise<string | null>;
  exportInto(path: string, data: Uint8Array): Promise<void>;
  /** Icon des laufenden Programms, mit `stored` das am Programm gespeicherte (leer = Original). */
  setAppIcon(png: Uint8Array, stored: boolean): Promise<void>;
  /** macOS: Dock neu starten, damit es das geänderte Icon zeigt. */
  refreshDock(): Promise<void>;
  fileSize(path: string): Promise<number>;
  /** Datei aus dem Notizordner in den gewählten Exportordner kopieren. */
  exportCopy(from: string, to: string): Promise<void>;
  /** [Name in der ZIP-Datei, Text] bzw. [Name, Datei im Notizordner]; false bei Abbruch. */
  exportZip(name: string, texts: [string, string][], files: [string, string][]): Promise<boolean>;
  print(): Promise<void>;
  backupDir(): Promise<string>;
  chooseBackupDir(): Promise<string | null>;
  backup(stamp: string, keep: number): Promise<string>;
  /** Liefert den Ordner mit dem bisherigen Stand oder null bei Abbruch. */
  restoreBackup(stamp: string): Promise<string | null>;
  purgeTrash(days: number): Promise<number>;
  setHistoryLimit(keep: number): Promise<void>;
  setTheme(theme: string): Promise<void>;
  chooseImport(): Promise<ImportFile[]>;
  setMenuLanguage(lang: string): Promise<void>;
  onAbout(handler: () => void): void;
  assetUrl(root: string, path: string, encrypted: boolean): string;
  onChange(handler: () => void): void;
  /** Von der Browser-Erweiterung abgelegte Seiten. */
  clips(): Promise<string[]>;
  clipRead(name: string): Promise<Uint8Array>;
  clipDone(name: string): Promise<void>;
  onClose(handler: () => Promise<void>): void;
}

/** Meldungen aus dem Kern kommen übersetzt an. */
const invoke = <T>(command: string, args?: InvokeArgs, options?: InvokeOptions) =>
  call<T>(command, args, options).catch((e) => Promise.reject(typeof e === "string" ? translateError(e) : e));

const binary = <T>(command: string, data: Uint8Array, headers: Record<string, string>) =>
  invoke<T>(command, data, { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(v)])) });

const tauri: Api = {
  openDefault: () => invoke("open_default"),
  setMenuLanguage: (lang) => invoke("set_language", { lang }),
  onAbout: (handler) => void addEventListener("nelly-about", handler),
  chooseVault: () => invoke("choose_vault"),
  isEncrypted: () => invoke("is_encrypted"),
  unlock: (password) => invoke("unlock", { password }),
  lock: () => invoke("lock"),
  enableEncryption: (password, stamp) => invoke("enable_encryption", { password, stamp }),
  disableEncryption: (password) => invoke("disable_encryption", { password }),
  changePassword: (old, password) => invoke("change_password", { old, new: password }),
  list: () => invoke("list"),
  search: (query, folder = "", skip = []) => invoke("search_notes", { query, folder, skip }),
  read: (path) => invoke("read_note", { path }),
  save: (path, content, base) => invoke("save_note", { path, content, base }),
  create: (folder, title, content) => invoke("create_note", { folder, title, content }),
  createFolder: (parent, name) => invoke("create_folder", { parent, name }),
  relocate: (path, folder, name) => invoke("relocate", { path, folder, name }),
  moveAttachments: (from, to) => invoke("move_attachments", { from, to }),
  duplicate: (path) => invoke("duplicate", { path }),
  trash: (path) => invoke("trash", { path }),
  trashList: () => invoke("trash_list"),
  unusedAttachments: () => invoke("unused_attachments"),
  noteSize: (path) => invoke("note_size", { path }),
  trashUnused: (files) => invoke("trash_unused", { files }),
  restore: (id) => invoke("restore", { id }),
  deleteForever: (id) => invoke("delete_forever", { id }),
  history: (path) => invoke("history", { path }),
  historyRead: (path, id) => invoke("history_read", { path, id }),
  snapshot: (path, content) => invoke("snapshot", { path, content }),
  attach: (note, name, data) => binary("attach", data, { "x-note": note, "x-name": name }),
  readBytes: async (path) => new Uint8Array(await invoke<ArrayBuffer>("read_bytes", { path })),
  openAttachment: (path, reveal = false) => invoke("open_attachment", { path, reveal }),
  saveAttachment: (path) => invoke("save_attachment", { path }),
  extractAttachment: (path) => invoke("extract_attachment", { path }),
  renameAttachment: (path, name) => invoke("rename_attachment", { path, name }),
  attachmentUsers: (path) => invoke("attachment_users", { path }),
  openUrl: (url) => invoke("open_url", { url }),
  getMeta: () => invoke("get_meta"),
  setMeta: (meta) => invoke("set_meta", { meta }),
  exportFile: (name, data) => binary("export_file", data, { "x-name": name }),
  chooseExportDir: (name) => invoke("choose_export_dir", { name }),
  exportInto: (path, data) => binary("export_into", data, { "x-name": path }),
  setAppIcon: (png, stored) => binary("set_app_icon", png, { "x-name": stored ? "stored" : "running" }),
  refreshDock: () => invoke("refresh_dock"),
  fileSize: (path) => invoke("file_size", { path }),
  exportCopy: (from, to) => invoke("export_copy", { from, to }),
  exportZip: (name, texts, files) => invoke("export_zip", { name, texts, files }),
  print: () => invoke("print_window"),
  backupDir: () => invoke("backup_dir"),
  chooseBackupDir: () => invoke("choose_backup_dir"),
  backup: (stamp, keep) => invoke("backup", { stamp, keep }),
  restoreBackup: (stamp) => invoke("restore_backup", { stamp }),
  purgeTrash: (days) => invoke("purge_trash", { days }),
  setHistoryLimit: (keep) => invoke("set_history_limit", { keep }),
  setTheme: (theme) => getCurrentWindow().setTheme(theme === "system" ? null : (theme as "light" | "dark")),
  chooseImport: async () =>
    (await invoke<string[]>("choose_import")).map((name, index) => ({
      name,
      read: async () => new Uint8Array(await invoke<ArrayBuffer>("import_read", { index })),
      onenote: () => invoke<OneNotePage[]>("import_onenote", { index }),
      unzip: (parent) => invoke<[string, string[]]>("import_zip", { index, parent }),
      sibling: async (path) => invoke<ArrayBuffer>("import_sibling", { index, path }).then((b) => new Uint8Array(b), () => null),
    })),
  // Verschlüsselte Bilder kommen entschlüsselt über das eigene "note:"-Protokoll.
  assetUrl: (root, path, encrypted) => (encrypted ? convertFileSrc(path, "note") : convertFileSrc(`${root}/${path}`)),
  onChange: (handler) => void listen("vault-changed", handler),
  clips: () => invoke<string[]>("clips"),
  clipRead: async (name) => new Uint8Array(await invoke<ArrayBuffer>("clip_read", { name })),
  clipDone: (name) => invoke("clip_done", { name }),
  onClose: (handler) =>
    void getCurrentWindow().onCloseRequested(async () => {
      // Bei einem Fehler bleibt das Fenster offen, damit nichts verloren geht.
      await handler();
    }),
};

export let api: Api = tauri;

/** Im normalen Browser (Entwicklung) ersetzt ein Speicher-Backend die Desktop-Funktionen. */
export async function initApi() {
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) api = (await import("./mock")).mock;
}
