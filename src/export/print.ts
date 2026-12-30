// Druckvorschau: zeigt genau das PDF, das gedruckt bzw. gespeichert wird.
import { t } from "../i18n";
import * as pdfjs from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "../core/api";
import { debounce, dialog, h, toast } from "../ui/dom";
import { DEFAULT_PDF, type PdfSettings } from "./pdfdoc";

pdfjs.GlobalWorkerOptions.workerSrc = worker;

async function render(pdf: Uint8Array, scale: number) {
  const task = pdfjs.getDocument({ data: pdf.slice() });
  const doc = await task.promise;
  const pages: HTMLCanvasElement[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale });
    const canvas = h("canvas", { width: viewport.width, height: viewport.height });
    await page.render({ canvas, viewport } as any).promise;
    pages.push(canvas);
  }
  await task.destroy();
  return pages;
}

export function printDialog(title: string, make: (s: PdfSettings) => Promise<Uint8Array>) {
  const settings: PdfSettings = { ...DEFAULT_PDF, ...JSON.parse(localStorage.getItem("pdf") ?? "{}") };
  const preview = h("div", { class: "preview-pages" });
  const info = h("span", { class: "count" });
  let pdf: Uint8Array | null = null;
  let generation = 0;

  async function update() {
    const mine = ++generation;
    pdf = null;
    info.textContent = t("Vorschau wird erstellt …");
    try {
      const data = await make(settings);
      const pages = await render(data, 1.3);
      if (mine !== generation) return;
      pdf = data;
      preview.replaceChildren(...pages);
      info.textContent = pages.length === 1 ? "1 Seite" : `${pages.length} Seiten`;
    } catch (e) {
      info.textContent = t("Vorschau nicht möglich: {0}", e);
    }
  }
  const later = debounce(update, 250);
  const change = (patch: Partial<PdfSettings>) => {
    Object.assign(settings, patch);
    localStorage.setItem("pdf", JSON.stringify(settings));
    later();
  };
  const select = <T extends string>(label: string, value: T, options: [T, string][], set: (v: T) => void) => {
    const el = h("select", { onchange: () => set(el.value as T) }, ...options.map(([v, t]) => h("option", { value: v }, t)));
    el.value = value;
    return h("label", {}, label, el);
  };

  async function print() {
    if (!pdf) return;
    info.textContent = t("Druck wird vorbereitet …");
    const pages = await render(pdf, 2.5);
    const root = h("div", { id: "print-root" }, ...pages.map((c) => h("img", { src: c.toDataURL("image/png") })));
    const size = settings.size === "LETTER" ? "letter" : settings.size;
    const style = h("style", {}, `@page { size: ${size} ${settings.landscape ? "landscape" : "portrait"}; margin: 0 }`);
    document.querySelector("#print-root")?.remove();
    document.head.append(style);
    document.body.append(root);
    await Promise.all([...root.querySelectorAll("img")].map((i) => i.decode().catch(() => {})));
    info.textContent = `${pages.length} Seiten`;
    // Der Systemdialog läuft weiter, nachdem print() zurückkehrt; der Inhalt bleibt bis zum Schließen stehen.
    await api.print().catch((e) => toast(t("Drucken nicht möglich: {0}", e)));
  }

  void update();
  return dialog<void>((close) => [
    h("h2", {}, t("Drucken / PDF")),
    h("div", { class: "print-layout" },
      h("div", { class: "print-settings" },
        select(t("Papier"), settings.size, [["A4", "A4"], ["A5", "A5"], ["LETTER", "Letter"]], (size) => change({ size })),
        select(t("Ausrichtung"), settings.landscape ? "l" : "p", [["p", t("Hochformat")], ["l", t("Querformat")]], (v) => change({ landscape: v === "l" })),
        select(t("Ränder"), String(settings.margin), [["10", t("Schmal (10 mm)")], ["20", t("Normal (20 mm)")], ["30", t("Breit (30 mm)")]], (v) => change({ margin: Number(v) })),
        select(t("Schriftgröße"), String(settings.fontSize), [["9", t("Klein")], ["11", t("Normal")], ["13", t("Groß")]], (v) => change({ fontSize: Number(v) })),
        h("p", { class: "hint" }, t("Seitenumbrüche fügst du im Editor mit ⤓ ein.")),
        info),
      preview),
    h("footer", {},
      h("button", { onclick: () => close() }, t("Schließen")),
      h("button", { onclick: async () => pdf && (await api.exportFile(`${title}.pdf`, pdf)) && toast(t("PDF gespeichert")) }, t("Als PDF speichern")),
      h("button", { class: "primary", onclick: print }, t("Drucken"))),
  ], "wide").then(() => document.querySelector("#print-root")?.remove());
}
