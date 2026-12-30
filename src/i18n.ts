// Sprache der Oberfläche. Die deutschen Texte sind die Schlüssel, Englisch ist der Standard.
// Ein Wechsel lädt die Oberfläche neu; deshalb darf t() auch beim Laden eines Moduls stehen.
// Weitere Sprachen: ein Wörterbuch wie en.ts anlegen und hier eintragen.
import { EN, ERRORS } from "./i18n/en";

export const LANGUAGES = [["en", "English"], ["de", "Deutsch"]] as const;
export type Lang = (typeof LANGUAGES)[number][0];

const stored = globalThis.localStorage?.getItem("lang");
export const lang: Lang = stored === "de" ? "de" : "en";
export const locale = lang === "de" ? "de-AT" : "en-GB";

export function setLanguage(next: string) {
  localStorage.setItem("lang", next);
  location.reload();
}

export const t = (german: string, ...args: unknown[]): string =>
  ((lang === "de" ? german : EN[german]) ?? german).replace(/\{(\d)\}/g, (_, i) => String(args[Number(i)]));

/** Meldungen aus dem Kern (Rust) sind deutsch und werden hier übersetzt. */
export function translateError(message: string): string {
  if (lang === "de") return message;
  for (const [german, english] of ERRORS) if (message.startsWith(german)) return english + message.slice(german.length);
  return message;
}
