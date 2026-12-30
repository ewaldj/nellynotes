// Bilder drehen und zuschneiden. Das Ergebnis wird als neue Datei gespeichert, das Original bleibt.
import { rotateIcon } from "./toolbar";
import { t } from "../i18n";
import { dialog, h } from "../ui/dom";

export interface EditedImage { data: Uint8Array; extension: "png" | "jpg"; width: number; naturalWidth: number }
type Crop = { x: number; y: number; w: number; h: number };

function rotated(source: HTMLCanvasElement, quarter: 1 | -1) {
  const out = h("canvas", { width: source.height, height: source.width });
  const g = out.getContext("2d")!;
  g.translate(out.width / 2, out.height / 2);
  g.rotate((quarter * Math.PI) / 2);
  g.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

async function encode(canvas: HTMLCanvasElement, jpeg: boolean, naturalWidth: number): Promise<EditedImage> {
  const blob = await new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error(t("Das Bild konnte nicht gespeichert werden.")))), jpeg ? "image/jpeg" : "image/png", 0.92));
  return { data: new Uint8Array(await blob.arrayBuffer()), extension: jpeg ? "jpg" : "png", width: canvas.width, naturalWidth };
}

async function load(data: Uint8Array, mime: string) {
  const bitmap = await createImageBitmap(new Blob([data as BlobPart], { type: mime }));
  const canvas = h("canvas", { width: bitmap.width, height: bitmap.height });
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

export async function rotateImage(data: Uint8Array, mime: string, quarter: 1 | -1) {
  const canvas = await load(data, mime);
  return encode(rotated(canvas, quarter), mime === "image/jpeg", canvas.width);
}

/** Zeigt das Bild; mit der Maus wird der Ausschnitt aufgezogen. */
export async function cropDialog(data: Uint8Array, mime: string): Promise<EditedImage | null> {
  let image = await load(data, mime);
  const naturalWidth = image.width;
  let crop: Crop | null = null;

  const view = h("canvas", { class: "crop-view" });
  const draw = () => {
    view.width = image.width;
    view.height = image.height;
    const g = view.getContext("2d")!;
    g.drawImage(image, 0, 0);
    if (!crop) return;
    // Außerhalb des Ausschnitts abdunkeln.
    g.fillStyle = "rgba(0,0,0,.55)";
    g.beginPath();
    g.rect(0, 0, view.width, view.height);
    g.rect(crop.x, crop.y, crop.w, crop.h);
    g.fill("evenodd");
    g.strokeStyle = "#fff";
    g.lineWidth = Math.max(2, view.width / 300);
    g.strokeRect(crop.x, crop.y, crop.w, crop.h);
  };

  const point = (e: PointerEvent) => {
    const r = view.getBoundingClientRect();
    const clamp = (v: number, max: number) => Math.round(Math.max(0, Math.min(v, max)));
    return { x: clamp(((e.clientX - r.left) * view.width) / r.width, view.width), y: clamp(((e.clientY - r.top) * view.height) / r.height, view.height) };
  };
  view.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    const start = point(e);
    const move = (m: PointerEvent) => {
      const end = point(m);
      crop = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) };
      draw();
    };
    view.addEventListener("pointermove", move);
    view.addEventListener("pointerup", () => {
      view.removeEventListener("pointermove", move);
      // Ein bloßer Klick hebt den Ausschnitt auf.
      if (crop && (crop.w < 8 || crop.h < 8)) crop = null;
      draw();
    }, { once: true });
  });

  const turn = (quarter: 1 | -1) => {
    image = rotated(image, quarter);
    crop = null;
    draw();
  };
  draw();

  const done = await dialog<boolean>((close) => [
    h("h2", {}, t("Bild zuschneiden und drehen")),
    h("p", { class: "setting-note" }, t("Ziehe mit der Maus den Bereich auf, der bleiben soll. Das Originalbild bleibt als Datei erhalten.")),
    h("div", { class: "crop-stage" }, view),
    h("footer", {},
      h("button", { type: "button", onclick: () => turn(-1) }, rotateIcon("left"), " ", t("Nach links drehen")),
      h("button", { type: "button", onclick: () => turn(1) }, rotateIcon("right"), " ", t("Nach rechts drehen")),
      h("span", { class: "grow" }),
      h("button", { type: "button", onclick: () => close(false) }, t("Abbrechen")),
      h("button", { type: "button", class: "primary", onclick: () => close(true) }, t("Übernehmen"))),
  ], "wide crop");
  if (!done) return null;

  let result = image;
  const area = crop as Crop | null;
  if (area) {
    result = h("canvas", { width: area.w, height: area.h });
    result.getContext("2d")!.drawImage(image, area.x, area.y, area.w, area.h, 0, 0, area.w, area.h);
  }
  return encode(result, mime === "image/jpeg", naturalWidth);
}
