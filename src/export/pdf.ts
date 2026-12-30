// PDF erzeugen. Wird erst bei Bedarf geladen (Schriften und pdfmake sind groß).
import type { Node as PMNode } from "@tiptap/pm/model";
import pdfMake from "pdfmake/build/pdfmake";
import mono from "dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf?url";
import sansBold from "dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf?url";
import sansBoldOblique from "dejavu-fonts-ttf/ttf/DejaVuSans-BoldOblique.ttf?url";
import sansOblique from "dejavu-fonts-ttf/ttf/DejaVuSans-Oblique.ttf?url";
import sans from "dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url";
import { isExternal } from "../core/paths";
import type { LoadFile } from "./html";
import { toPdfDefinition, type PdfSettings, type Picture } from "./pdfdoc";

let fonts: Promise<void> | null = null;

async function base64(url: string) {
  const blob = await (await fetch(url)).blob();
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

function loadFonts() {
  return (fonts ??= (async () => {
    const files = { "s.ttf": sans, "sb.ttf": sansBold, "si.ttf": sansOblique, "sbi.ttf": sansBoldOblique, "m.ttf": mono };
    const vfs: Record<string, string> = {};
    for (const [name, url] of Object.entries(files)) vfs[name] = await base64(url);
    const maker = pdfMake as any;
    maker.addVirtualFileSystem(vfs);
    maker.addFonts({
      Sans: { normal: "s.ttf", bold: "sb.ttf", italics: "si.ttf", bolditalics: "sbi.ttf" },
      Mono: { normal: "m.ttf", bold: "m.ttf", italics: "m.ttf", bolditalics: "m.ttf" },
    });
    // Nichts aus dem Netz nachladen.
    maker.setUrlAccessPolicy?.(() => false);
  })());
}

/** pdfmake kennt nur PNG und JPEG; alles andere wird über ein Canvas umgewandelt. */
async function picture(url: string): Promise<Picture | null> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const width = img.naturalWidth || 600;
  const height = img.naturalHeight || 400;
  const jpeg = url.startsWith("data:image/jpeg");
  if ((jpeg || url.startsWith("data:image/png")) && width <= 2400) return { data: url, width, height };
  const scale = Math.min(1, 2400 / width);
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL(jpeg ? "image/jpeg" : "image/png", 0.9), width, height };
}

export async function toPdf(doc: PMNode, title: string, loadImage: LoadFile, settings: PdfSettings): Promise<Uint8Array> {
  await loadFonts();
  const sources = new Set<string>();
  doc.descendants((n) => void (n.type.name === "image" && sources.add(n.attrs.src)));
  const pictures = new Map<string, Picture>();
  for (const src of sources) {
    const url = isExternal(src) ? (src.startsWith("data:") ? src : null) : await loadImage(src);
    const p = url ? await picture(url) : null;
    if (p) pictures.set(src, p);
  }
  return new Uint8Array(await (pdfMake as any).createPdf(toPdfDefinition(doc, title, pictures, settings)).getBuffer());
}
