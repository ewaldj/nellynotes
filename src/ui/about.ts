// „Über NellyNotes“: Nelly, die Pfoten und wer dahintersteht.
import nelly from "../assets/nelly.svg";
import paw from "../assets/paw.svg?raw";
declare const __VERSION__: string;

import { api } from "../core/api";
import { t } from "../i18n";
import { dialog, h } from "./dom";

export const nellyPicture = () => h("img", { class: "nelly", src: nelly, alt: "Nelly" });

export const pawIcon = () => {
  const el = h("span", { class: "paw", "aria-hidden": "true" });
  el.innerHTML = paw; // Eigene Datei der App.
  return el;
};

const link = (text: string, url: string) =>
  h("a", { href: url, onclick: (e: Event) => (e.preventDefault(), void api.openUrl(url)) }, text);

export const aboutDialog = () =>
  dialog<void>((close) => [
    nellyPicture(),
    h("h2", {}, pawIcon(), "NellyNotes", pawIcon()),
    h("p", {}, `NNotes · Version ${__VERSION__}`),
    h("p", {}, t("Anleitungen und Wissen – lokal, als Markdown, auf Wunsch verschlüsselt.")),
    h("p", { class: "about-author" }, "Ewald Jeitler", h("br"), link("ewald@jeitler.cc", "mailto:ewald@jeitler.cc"), h("br"), link("https://www.jeitler.cc", "https://www.jeitler.cc")),
    h("footer", {}, h("button", { class: "primary", onclick: () => close(null) }, t("Schließen"))),
  ], "about");
