// Sperrbildschirm und Passwortdialoge der Verschlüsselung.
import { t } from "../i18n";
import { dialog, h } from "./dom";
import { nellyPicture } from "./about";
import { eyeIcon } from "./icons";

export const MIN_PASSWORD = 8;

const field = (label: string) => {
  const input = h("input", { type: "password", "aria-label": label, autocomplete: "off", spellcheck: false });
  const eye = h("button", { type: "button", class: "eye" });
  const show = (visible: boolean) => {
    input.type = visible ? "text" : "password";
    const hint = visible ? t("Passwort verbergen") : t("Passwort anzeigen");
    eye.title = hint;
    eye.setAttribute("aria-label", hint);
    eye.setAttribute("aria-pressed", String(visible));
    eye.replaceChildren(eyeIcon(visible));
  };
  eye.onclick = () => (show(input.type === "password"), input.focus());
  show(false);
  return { input, row: h("div", { class: "password" }, h("span", {}, label), h("div", { class: "password-box" }, input, eye)) };
};
const problem = () => h("p", { class: "password-error", role: "alert" });

/** Bleibt stehen, bis das Passwort stimmt. */
export function lockScreen(folder: string, unlock: (password: string) => Promise<number>, chooseOther: () => Promise<unknown>): Promise<number> {
  return new Promise((resolve) => {
    let done = false;
    const password = field(t("Passwort"));
    const error = problem();
    const button = h("button", { class: "primary" }, t("Entsperren"));
    const form = h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (button.disabled || !password.input.value) return;
        button.disabled = true;
        button.textContent = t("Wird entsperrt …");
        error.textContent = "";
        try {
          const added = await unlock(password.input.value);
          done = true;
          el.close();
          el.remove();
          resolve(added);
        } catch (x) {
          error.textContent = String(x instanceof Error ? x.message : x);
          button.disabled = false;
          button.textContent = t("Entsperren");
          password.input.select();
        }
      },
    },
      nellyPicture(),
      h("h2", {}, t("🔒 Notizen sind gesperrt")),
      h("p", { class: "setting-note" }, folder),
      password.row, error,
      h("footer", {},
        h("button", { type: "button", onclick: () => chooseOther().catch((x) => (error.textContent = String(x))) }, t("Anderen Ordner wählen …")),
        button));
    const el = h("dialog", { class: "lock-screen" }, form);
    // Escape darf die Sperre nicht schließen.
    el.addEventListener("cancel", (e) => e.preventDefault());
    el.addEventListener("close", () => done || el.showModal());
    document.body.append(el);
    el.showModal();
    password.input.focus();
  });
}

/** Einmalige Frage beim ersten Start. null: nicht entschieden. */
export const offerEncryption = () =>
  dialog<boolean>((close) => [
    h("h2", {}, t("Notizen verschlüsseln?")),
    h("p", { class: "notice-line" }, t("Mit Verschlüsselung sind deine Notizen und Anhänge durch ein Passwort geschützt, das du bei jedem Start eingibst.")),
    h("p", { class: "setting-note" }, t("Ohne das Passwort sind die Daten verloren. Datei- und Ordnernamen bleiben sichtbar. Du kannst das später unter Einstellungen → Sicherheit ändern.")),
    h("footer", {},
      h("button", { onclick: () => close(false) }, t("Ohne Verschlüsselung")),
      h("button", { class: "primary", onclick: () => close(true) }, t("Verschlüsseln (empfohlen)"))),
  ], "password-dialog");

/** Neues Passwort zweimal; beim Ändern zusätzlich das alte. */
export function newPassword(change: boolean): Promise<{ old: string; password: string } | null> {
  const old = field(t("Bisheriges Passwort"));
  const first = field(change ? t("Neues Passwort") : t("Passwort"));
  const second = field(t("Passwort wiederholen"));
  const understood = h("input", { type: "checkbox" });
  const error = problem();
  return dialog<{ old: string; password: string }>((close) => [
    h("form", {
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (first.input.value.length < MIN_PASSWORD) error.textContent = t("Mindestens {0} Zeichen.", MIN_PASSWORD);
        else if (first.input.value !== second.input.value) error.textContent = t("Die beiden Eingaben stimmen nicht überein.");
        else if (!change && !understood.checked) error.textContent = t("Bitte bestätige den Hinweis.");
        else close({ old: old.input.value, password: first.input.value });
      },
    },
      h("h2", {}, change ? t("Passwort ändern") : t("Verschlüsselung einschalten")),
      change ? old.row : null, first.row, second.row,
      change
        ? h("p", { class: "setting-note" }, t("Ältere Sicherungen lassen sich weiterhin nur mit dem alten Passwort öffnen."))
        : h("label", { class: "setting check" }, understood, h("span", {}, t("Mir ist klar: Ohne das Passwort sind meine Daten unwiederbringlich verloren."))),
      error,
      h("footer", {}, h("button", { type: "button", onclick: () => close(null) }, t("Abbrechen")), h("button", { class: "primary" }, change ? t("Ändern") : t("Verschlüsseln")))),
  ], "password-dialog");
}

export function currentPassword(): Promise<string | null> {
  const password = field(t("Passwort"));
  return dialog<string>((close) => [
    h("form", { onsubmit: (e: Event) => (e.preventDefault(), close(password.input.value || null)) },
      h("h2", {}, t("Verschlüsselung ausschalten")),
      h("p", { class: "setting-note" }, t("Alle Notizen und Anhänge werden wieder als lesbare Dateien gespeichert.")),
      password.row,
      h("footer", {}, h("button", { type: "button", onclick: () => close(null) }, t("Abbrechen")), h("button", { class: "primary" }, t("Entschlüsseln")))),
  ], "password-dialog");
}

/** Hinweis mit einem Knopf, der gelesen werden soll. */
export const notice = (title: string, ...lines: string[]) =>
  dialog<void>((close) => [
    h("h2", {}, title),
    ...lines.map((line) => h("p", { class: "notice-line" }, line)),
    h("footer", {}, h("button", { class: "primary", onclick: () => close(null) }, "OK")),
  ], "password-dialog");

/** Sperrt die Oberfläche, solange Dateien umgeschrieben werden. */
export function busy(text: string): () => void {
  const el = h("dialog", { class: "password-dialog" }, h("p", {}, text));
  el.addEventListener("cancel", (e) => e.preventDefault());
  document.body.append(el);
  el.showModal();
  return () => (el.close(), el.remove());
}
