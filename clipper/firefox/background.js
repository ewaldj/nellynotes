// Holt den Ausschnitt aus der Seite, bettet die Bilder ein und legt ihn im Download-Ordner ab.
// NellyNotes übernimmt ihn von dort und löscht die Datei.

const FOLDER = "NellyNotes-Clips";
const MAX_IMAGE = 8 * 1024 * 1024;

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

async function save(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  await Promise.all([...doc.querySelectorAll("img[src]")].map(async (img) => {
    const src = img.getAttribute("src");
    if (!/^https?:/i.test(src)) return;
    try {
      const blob = await (await fetch(src, { credentials: "include" })).blob();
      if (blob.type.startsWith("image/") && blob.size <= MAX_IMAGE) img.setAttribute("src", await dataUrl(blob));
    } catch {
      // Bild bleibt als Adresse stehen.
    }
  }));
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
