import { LANGUAGES, lang, setLanguage, t } from "../i18n";
import { confirmBox, dialog, h, toast } from "./dom";
import { api, type Meta } from "../core/api";
import { TOOLS, toolIcon } from "../editor/toolbar";
import { ICON_COLORS, iconSvg, isMac } from "./app-icon";

export interface UiSettings {
  theme: string;
  zoom: number;
  uiScale: number;
  hidden: string[];
  spellcheck: boolean;
  font: string;
  iconColor: string;
  /** Funktionen der Werkzeugleiste, die nur unter „…“ erscheinen. */
  toolbarHidden: string[];
  textWidth: number;
  sort: string;
  compact: boolean;
  /** Automatisch sperren nach so vielen Minuten ohne Eingabe; 0 = nie. */
  lockMinutes: number;
  webClipper: boolean;
}

interface Actions {
  settings: UiSettings;
  change(patch: Partial<UiSettings>): void;
  meta(): Meta;
  changeMeta(patch: Partial<Meta>): Promise<unknown>;
  folder(): string;
  chooseFolder(): Promise<unknown>;
  /** Ordner und Vorlagen für neue Notizen als [Wert, Anzeigename]. */
  noteFolders(): [string, string][];
  templates(): [string, string][];
  manageTemplates(): unknown;
  /** Liefert die angelegte Datei. */
  backupNow(): Promise<string>;
  restoreBackup(): Promise<unknown>;
  tidyAttachments(): Promise<unknown>;
  encrypted(): boolean;
  lockNow(): unknown;
  enableEncryption(): unknown;
  disableEncryption(): unknown;
  changePassword(): unknown;
}

type Options = readonly (readonly [string | number, string])[];

/** Prozent; 100 % entspricht 15 px Notiztext. */
const NOTE_SIZES = [80, 90, 100, 110, 120, 135, 150, 175, 200];
const MENU_ITEMS = [["favorites", t("Favoriten")], ["tasks", t("Aufgaben")], ["tags", t("Tags")]];
const CURRENT = "*";

function select(label: string, options: Options, value: string | number, set: (v: string) => unknown) {
  const el = h("select", { "aria-label": label, onchange: () => set(el.value) },
    ...options.map(([v, text]) => h("option", { value: String(v) }, text)));
  el.value = String(value);
  return h("label", { class: "setting" }, h("span", {}, label), el);
}

/** Ganze Zahl ab 1; Unsinn stellt den bisherigen Wert wieder her. */
function number(label: string, value: number, set: (n: number) => unknown) {
  const el = h("input", { type: "number", min: "1", max: "999", step: "1", value: String(value), "aria-label": label, onchange: () => {
    const n = Number(el.value);
    if (Number.isInteger(n) && n >= 1 && n <= 999) set((value = n));
    else el.value = String(value);
  } });
  return h("label", { class: "setting" }, h("span", {}, label), el);
}

function check(label: string, checked: boolean, set: (on: boolean) => unknown, icon?: Node | string) {
  const box = h("input", { type: "checkbox", checked, onchange: () => set(box.checked) });
  return h("label", { class: "setting check" }, box, icon === undefined ? null : h("span", { class: "tool-icon", "aria-hidden": "true" }, icon), h("span", {}, label));
}

const heading = (text: string) => h("h3", {}, text);
const note = (text: string) => h("p", { class: "setting-note" }, text);

function folderRow(path: () => Promise<string>, button: string, choose: () => Promise<unknown>) {
  const shown = h("code", { class: "setting-path" });
  const update = () => path().then((p) => (shown.textContent = p));
  update();
  return [shown, h("button", { type: "button", class: "outlined", onclick: async () => (await choose(), await update()) }, button)];
}

/** Alle Änderungen wirken sofort. */
export function settingsDialog(a: Actions) {
  const { settings, change } = a;
  // Mit Tastenkürzel gezoomte Werte zwischen den Stufen bleiben wählbar.
  const sizes = [...new Set([...NOTE_SIZES, settings.zoom])].sort((x, y) => x - y);

  let closeSettings = () => {};

  const iconColors = () => {
    const swatches = ICON_COLORS.map(([color, name]) => {
      const picture = h("img", { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg(color))}`, alt: "" });
      const button = h("button", { type: "button", class: "icon-color", title: name, "aria-label": name, onclick: () => {
        change({ iconColor: color });
        for (const b of swatches) b.setAttribute("aria-pressed", String(b === button));
      } }, picture);
      button.setAttribute("aria-pressed", String(settings.iconColor === color));
      return button;
    });
    return h("div", { class: "icon-colors", role: "group", "aria-label": t("Farbe des App-Icons") }, ...swatches);
  };

  const appearance = () => [
    select(t("Sprache der Oberfläche"), LANGUAGES, lang, setLanguage),
    select(t("Design"), [["system", t("Wie das System")], ["light", t("Hell")], ["dark", t("Dunkel")]], settings.theme, (v) => change({ theme: v })),
    select(t("Schriftgröße der Notiz"), sizes.map((z) => [z, `${Math.round((15 * z) / 100)} px (${z} %)`] as const), settings.zoom, (v) => change({ zoom: Number(v) })),
    select(t("Schriftgröße der Listen"), [[90, t("Klein")], [100, t("Normal")], [115, t("Groß")], [130, t("Sehr groß")]], settings.uiScale, (v) => change({ uiScale: Number(v) })),
    ...(isMac ? [
      heading(t("Farbe des App-Icons")),
      iconColors(),
      h("button", { type: "button", class: "outlined", onclick: () => api.refreshDock().catch((e) => toast(String(e))) }, t("Dock aktualisieren")),
    ] : []),
    heading(t("Speicherort der Notizen")),
    ...folderRow(async () => a.folder(), t("Anderen Ordner wählen …"), a.chooseFolder),
    note(t("Deine Notizen werden dabei nicht verschoben. Die App zeigt dann die Notizen aus dem gewählten Ordner.")),
  ];

  const writing = () => [
    select(t("Schriftart der Notiz"), [["system", t("Standard")], ["serif", t("Klassisch (Georgia)")], ["mono", t("Schreibmaschine (Menlo)")]], settings.font, (v) => change({ font: v })),
    select(t("Textbreite"), [[0, t("Volle Breite")], [900, t("Mittel")], [700, t("Schmal")]], settings.textWidth, (v) => change({ textWidth: Number(v) })),
    check(t("Rechtschreibprüfung"), settings.spellcheck, (on) => change({ spellcheck: on })),
    heading(t("Neue Notizen")),
    select(t("Ordner"), [[CURRENT, t("Der gerade gewählte")], ...a.noteFolders()], a.meta().newFolder ?? CURRENT,
      (v) => a.changeMeta({ newFolder: v === CURRENT ? null : v })),
    select(t("Vorlage"), [["", t("Leere Notiz")], ...a.templates()], a.meta().template ?? "", (v) => a.changeMeta({ template: v })),
    h("button", { type: "button", class: "outlined", onclick: () => (closeSettings(), a.manageTemplates()) }, t("Vorlagen verwalten …")),
  ];

  const tools = () => [
    note(t("Abgewählte Funktionen stehen in der Leiste unter „…“ ganz rechts.")),
    h("div", { class: "tool-checks" }, ...TOOLS.map(([id, label]) => check(label, !settings.toolbarHidden.includes(id), (on) =>
      change({ toolbarHidden: on ? settings.toolbarHidden.filter((k) => k !== id) : [...settings.toolbarHidden, id] }), toolIcon(id)))),
  ];

  const lists = () => [
    select(t("Sortierung"), [["date", t("Zuletzt geändert")], ["name", t("Name (A–Z)")]], settings.sort, (v) => change({ sort: v })),
    check(t("Kompakte Notizliste (nur Titel)"), settings.compact, (on) => change({ compact: on })),
    heading(t("Im linken Menü anzeigen")),
    ...MENU_ITEMS.map(([key, label]) => check(label, !settings.hidden.includes(key), (on) =>
      change({ hidden: on ? settings.hidden.filter((k) => k !== key) : [...settings.hidden, key] }))),
  ];

  // Das Ergebnis steht im Dialog: eine Kurzmeldung läge verdeckt dahinter.
  const backupStatus = h("p", { class: "setting-note backup-status", role: "status" });
  const backupButton = () => {
    const button = h("button", { type: "button", class: "outlined", onclick: async () => {
      button.disabled = true;
      button.textContent = t("Sichere …");
      backupStatus.textContent = t("Die Sicherung läuft. Bei vielen Anhängen dauert das einige Minuten.");
      try {
        backupStatus.textContent = `✓ ${t("Gesichert: {0}", await a.backupNow())}`;
      } catch (e) {
        backupStatus.textContent = t("Sicherung fehlgeschlagen: {0}", e instanceof Error ? e.message : String(e));
      }
      button.disabled = false;
      button.textContent = t("Jetzt sichern");
    } }, t("Jetzt sichern"));
    return button;
  };

  const safety = () => {
    const trash = select(t("Papierkorb leeren"), [[0, t("Nie")], [30, t("Nach 30 Tagen")], [90, t("Nach 90 Tagen")]], a.meta().trashDays ?? 0, async (v) => {
      const days = Number(v);
      const due = days ? (await api.trashList()).filter((t) => Date.now() - t.deleted > days * 86_400_000).length : 0;
      if (due && !(await confirmBox(t("Endgültig löschen?"), t("{0} Einträge im Papierkorb sind älter als {1} Tage. Sie werden sofort gelöscht und können nicht wiederhergestellt werden.", due, days), t("Löschen")))) {
        trash.querySelector("select")!.value = String(a.meta().trashDays ?? 0);
        return;
      }
      await a.changeMeta({ trashDays: days });
    });
    return [
      heading(t("Automatische Sicherung")),
      select(t("Als ZIP sichern"), [["", t("Aus")], ["daily", t("Täglich")], ["weekly", t("Wöchentlich")]], a.meta().backup ?? "", (v) => a.changeMeta({ backup: v as Meta["backup"] })),
      ...folderRow(() => api.backupDir(), t("Sicherungsordner wählen …"), () => api.chooseBackupDir().catch((e) => toast(String(e)))),
      number(t("Sicherungen aufbewahren"), a.meta().backups ?? 10, (backups) => a.changeMeta({ backups })),
      h("div", { class: "setting-actions" },
        backupButton(),
        h("button", { type: "button", class: "outlined", onclick: () => (closeSettings(), a.restoreBackup()) }, t("Wiederherstellen …"))),
      backupStatus,
      note(t("Gesichert wird, solange die App läuft. Ältere Sicherungen werden gelöscht; Papierkorb und alte Versionen sind nicht enthalten.")),
      heading(t("Ordnung")),
      trash,
      select(t("Alte Versionen je Notiz"), [[10, "10"], [25, "25"], [50, "50"], [100, "100"]], a.meta().versions ?? 50, (v) => a.changeMeta({ versions: Number(v) })),
      note(t("Überzählige Versionen werden entfernt, sobald die Notiz das nächste Mal eine neue bekommt.")),
      h("div", { class: "setting-actions" },
        h("button", { type: "button", class: "outlined", onclick: () => (closeSettings(), a.tidyAttachments()) }, t("Unbenutzte Anhänge aufräumen …"))),
      note(t("Sucht Dateien, die in keiner Notiz mehr vorkommen. Vor dem Verschieben wird nachgefragt.")),
      heading("Web-Clipper"),
      check(t("Web-Clips aus dem Download-Ordner übernehmen"), settings.webClipper, (webClipper) => change({ webClipper })),
      note(t("Die Firefox-Erweiterung legt Ausschnitte in „Downloads/NellyNotes-Clips“ ab. NellyNotes übernimmt sie in den Ordner „Web-Clips“ und löscht die Datei.")),
    ];
  };

  const security = () => {
    const button = (text: string, run: () => unknown) => h("button", { type: "button", class: "outlined", onclick: () => run() }, text);
    if (!a.encrypted()) {
      return [
        heading(t("Verschlüsselung")),
        note(t("Notizen, Anhänge, alte Versionen und Papierkorb werden mit deinem Passwort verschlüsselt (age-Format). Du gibst es bei jedem Start ein.")),
        note(t("Datei- und Ordnernamen bleiben sichtbar. Ohne Passwort sind die Daten unwiederbringlich verloren.")),
        button(t("Verschlüsselung einschalten …"), a.enableEncryption),
      ];
    }
    return [
      heading(t("Verschlüsselung ist eingeschaltet")),
      note(t("Die Datei „schluessel.age“ im Notizordner gehört untrennbar zu deinen Notizen. Lösche sie nie.")),
      button(t("Jetzt sperren"), a.lockNow),
      button(t("Passwort ändern …"), a.changePassword),
      select(t("Automatisch sperren"), [[0, t("Nie")], [5, t("Nach 5 Minuten")], [15, t("Nach 15 Minuten")], [60, t("Nach 1 Stunde")]], settings.lockMinutes, (v) => change({ lockMinutes: Number(v) })),
      heading(t("Ausschalten")),
      button(t("Verschlüsselung ausschalten …"), a.disableEncryption),
    ];
  };

  const tabs: [string, () => Node[]][] = [[t("Darstellung"), appearance], [t("Schreiben"), writing], [t("Werkzeugleiste"), tools], [t("Listen & Menü"), lists], [t("Sicherung & Ordnung"), safety], [t("Sicherheit"), security]];

  return dialog<void>((close) => {
    closeSettings = () => close(null);
    const panel = h("div", { class: "settings-panel", role: "tabpanel" });
    const buttons = tabs.map(([name, build]) => h("button", { type: "button", role: "tab", onclick: () => show(name, build) }, name));
    const show = (name: string, build: () => Node[]) => {
      for (const b of buttons) (b.classList.toggle("on", b.textContent === name), b.setAttribute("aria-selected", String(b.textContent === name)));
      panel.replaceChildren(...build());
    };
    show(...tabs[0]);
    return [
      h("h2", {}, t("Einstellungen")),
      h("div", { class: "tabs", role: "tablist" }, ...buttons),
      panel,
      h("footer", {}, h("button", { class: "primary", onclick: () => close(null) }, t("Fertig"))),
    ];
  }, "settings");
}
