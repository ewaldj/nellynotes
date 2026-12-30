// Vorlagen verwalten. Eigene Vorlagen sind gewöhnliche Notizen im Ordner „Vorlagen“.
import { t } from "../i18n";
import { dialog, h } from "./dom";

export interface Template {
  /** Mitgeliefert: der Name. Eigene: der Pfad. */
  key: string;
  name: string;
  /** Die Notiz im Ordner „Vorlagen“; bei unveränderten mitgelieferten Vorlagen keine. */
  path?: string;
  builtIn?: { name: string; title: string; body: string };
}

interface Actions {
  list(): Template[];
  create(): Promise<string | null>;
  /** Öffnet die Vorlage im Editor; mitgelieferte werden dabei kopiert. */
  edit(template: Template): Promise<unknown>;
  rename(template: Template): Promise<unknown>;
  duplicate(template: Template): Promise<unknown>;
  /** Legt die eigene Fassung in den Papierkorb. */
  remove(template: Template): Promise<unknown>;
  open(path: string): Promise<unknown>;
}

export const templateDialog = (a: Actions) =>
  dialog<void>((close) => {
    const rows = h("div", { class: "template-list" });
    const button = (text: string, run: () => unknown) => h("button", { type: "button", class: "outlined", onclick: () => run() }, text);
    const update = () => rows.replaceChildren(...a.list().map((item) => {
      const then = (job: (item: Template) => Promise<unknown>) => async () => (await job(item), update());
      const actions = [
        button(item.builtIn && !item.path ? t("Anpassen") : t("Bearbeiten"), () => (close(null), a.edit(item))),
        button(t("Duplizieren"), then(a.duplicate)),
        !item.builtIn ? button(t("Umbenennen"), then(a.rename)) : null,
        !item.builtIn ? button(t("Löschen"), then(a.remove)) : item.path ? button(t("Zurücksetzen"), then(a.remove)) : null,
      ];
      const kind = !item.builtIn ? t("eigene") : item.path ? t("mitgeliefert, angepasst") : t("mitgeliefert");
      return h("div", { class: "template-row" }, h("div", { class: "template-name" }, h("strong", {}, item.name), h("small", {}, kind)), ...actions);
    }));
    update();
    return [
      h("h2", {}, t("Vorlagen verwalten")),
      h("p", { class: "setting-note" }, t("„{{datum}}“ wird beim Anlegen einer Notiz durch das heutige Datum ersetzt. Gelöschtes und Zurückgesetztes liegt im Papierkorb.")),
      rows,
      h("footer", {},
        button(t("Neue Vorlage …"), async () => {
          const path = await a.create();
          if (path) (close(null), await a.open(path));
        }),
        h("button", { class: "primary", onclick: () => close(null) }, t("Fertig"))),
    ];
  }, "template-dialog");
