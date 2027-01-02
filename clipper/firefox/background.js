// Holt den Ausschnitt aus der Seite, bettet die Bilder ein und legt ihn im Download-Ordner ab.
// NellyNotes übernimmt ihn von dort und löscht die Datei.

const FOLDER = "NellyNotes-Clips";
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_WIDTH = 1200;
// Mehr eingebettete Bilder machen die Datei zu groß, um sie zu speichern und zu übernehmen.
const BUDGET = 40 * 1024 * 1024;

async function clip(tabId, mode, frameId = 0) {
  try {
    await browser.tabs.executeScript(tabId, { file: "clip.js", frameId });
    return await browser.tabs.sendMessage(tabId, { mode }, { frameId });
  } catch (e) {
    console.error(e);
    return "failed";
  }
}

const dataUrl = (blob) => new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.readAsDataURL(blob);
});

/** Große Fotos verkleinern; Vektoren und animierte Bilder bleiben, wie sie sind. */
async function shrink(blob) {
  if (blob.size < 200 * 1024 || /svg|gif/.test(blob.type)) return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_WIDTH / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const small = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
    return small && small.size < blob.size ? small : blob;
  } catch {
    return blob;
  }
}

/** Bettet die Bilder ein, wenige gleichzeitig und jedes mit Zeitgrenze. */
async function embed(images) {
  let used = 0;
  let next = 0;
  const worker = async () => {
    while (next < images.length) {
      const img = images[next++];
      const src = img.getAttribute("src");
      if (!/^https?:/i.test(src)) continue;
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 15_000);
      try {
        const blob = await (await fetch(src, { credentials: "include", signal: stop.signal })).blob();
        if (!blob.type.startsWith("image/") || blob.size > MAX_IMAGE) continue;
        const data = await dataUrl(await shrink(blob));
        if (used + data.length > BUDGET) continue;
        used += data.length;
        img.setAttribute("src", data);
      } catch {
        // Bild bleibt als Adresse stehen.
      } finally {
        clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

async function save(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  await embed([...doc.querySelectorAll("img[src]")]);
  const url = URL.createObjectURL(new Blob(["<!doctype html>\n" + doc.documentElement.outerHTML], { type: "text/html" }));
  await browser.downloads.download({ url, filename: `${FOLDER}/clip-${Date.now()}.html`, saveAs: false, conflictAction: "uniquify" });
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

browser.runtime.onMessage.addListener((message) => {
  if (message.type === "clip") return clip(message.tabId, message.mode);
  if (message.type === "save") return save(message.html);
});

browser.contextMenus.create({ id: "selection", title: `NellyNotes: ${browser.i18n.getMessage("selection")}`, contexts: ["selection"] });
browser.contextMenus.create({ id: "pick", title: `NellyNotes: ${browser.i18n.getMessage("pick")}`, contexts: ["page", "image", "link"] });
browser.contextMenus.onClicked.addListener((info, tab) => clip(tab.id, info.menuItemId, info.frameId));
