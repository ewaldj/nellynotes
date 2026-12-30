// Farbe des App-Icons: aus der SVG-Vorlage gezeichnet und zur Laufzeit ins Dock gesetzt.
import icon from "../../assets/nnotes-icon.svg?raw";
import { api } from "../core/api";
import { t } from "../i18n";

const BROWN = "#4A3B34";
export const isMac = /Mac/.test(navigator.userAgent);

/** Wert "" = Original. */
export const ICON_COLORS: [string, string][] = [
  ["", t("Braun")],
  ["#2C2C2E", t("Schwarz")],
  ["#0A64C9", t("Blau")],
  ["#1E7A46", t("Grün")],
  ["#C0342B", t("Rot")],
  ["#C96A10", t("Orange")],
  ["#6E3FB0", t("Violett")],
  ["#C2337A", t("Pink")],
];

export const iconSvg = (color: string) => icon.replace(`fill="${BROWN}"`, `fill="${color || BROWN}"`);

async function render(color: string, margin: number) {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg(color))}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  canvas.getContext("2d")!.drawImage(image, margin, margin, 512 - 2 * margin, 512 - 2 * margin);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG");
  return new Uint8Array(await blob.arrayBuffer());
}

export async function setIconColor(color: string) {
  // Das laufende Programm zeigt das Bild unverändert: randlos, damit es so groß wie die Nachbarn ist.
  await api.setAppIcon(await render(color, 0), false);
  // Am Programm gespeichert (beendet) braucht macOS den Rand; "" = Original aus dem Programmpaket.
  await api.setAppIcon(color ? await render(color, (512 * 100) / 1024) : new Uint8Array(), true);
}
