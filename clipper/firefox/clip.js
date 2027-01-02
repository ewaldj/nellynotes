// Läuft auf Abruf in der Seite. Kopiert nur, was sichtbar ist.
(() => {
  if (window.nellyClip) return;

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "EMBED", "CANVAS", "SVG", "BUTTON", "INPUT", "SELECT", "TEXTAREA"]);
  const KEEP = ["href", "src", "alt", "width", "height", "colspan", "rowspan", "align", "start", "class"];
  const INLINE = new Set(["SPAN", "A", "B", "I", "EM", "STRONG", "FONT", "SMALL"]);

  /** Nachgeladene Bilder zeigen erst nur einen Platzhalter; die echte Adresse steht daneben (heise: <a-img src>). */
  function imageSource(img) {
    const shown = img.currentSrc || img.src;
    const real = img.getAttribute("data-src") || (img.parentElement?.tagName === "A-IMG" && img.parentElement.getAttribute("src"));
    return shown.startsWith("data:") && real ? new URL(real, document.baseURI).href : shown;
  }

  /** Kopie des Knotens ohne Unsichtbares; mit "range" nur der markierte Teil, mit "page" ohne Beiwerk. */
  function copy(node, range, page) {
    if (range && !range.intersectsNode(node)) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      let text = node.data;
      if (range) text = text.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : text.length);
      return document.createTextNode(text);
    }
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName.toUpperCase()) || node.id === "nelly-clip-hint") return null;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return null;
    // Menüs, Fußzeile und eingeblendete Banner gehören nicht zum Inhalt.
    if (page && (node.tagName === "NAV" || node.tagName === "FOOTER" || (style.position === "fixed" && node !== document.body))) return null;
    const out = document.createElement(node.tagName);
    for (const name of KEEP) if (node.hasAttribute(name)) out.setAttribute(name, node.getAttribute(name));
    if (out.hasAttribute("href") && node.href) out.setAttribute("href", node.href);
    if (node.tagName === "IMG") out.setAttribute("src", imageSource(node));
    for (const child of node.childNodes) {
      const c = copy(child, range, page);
      if (c) out.append(c);
    }
    // Als Block dargestellter Text stünde sonst ohne Umbruch am Text davor.
    if (INLINE.has(node.tagName) && style.display === "block" && node.previousSibling) out.prepend(document.createElement("br"));
    return out;
  }

  /** Umgibt Teile einer Tabelle oder Liste wieder mit ihrem Rahmen. */
  function framed(el, result) {
    const tag = el.tagName;
    if (["TD", "TH", "TR", "THEAD", "TBODY", "TFOOT"].includes(tag)) {
      const table = document.createElement("table");
      if (tag === "TD" || tag === "TH") table.insertRow().append(result);
      else table.append(result);
      return table;
    }
    if (tag === "LI") {
      const list = document.createElement(el.parentElement.tagName);
      list.append(result);
      return list;
    }
    if (el.closest("pre") && tag !== "PRE") {
      const pre = document.createElement("pre");
      pre.append(result);
      return pre;
    }
    return result;
  }

  /** Der Hauptinhalt, sonst die ganze Seite. Auf Übersichtsseiten ist jeder Anriss ein eigenes <article>. */
  function wholePage() {
    const size = (el) => (el.innerText ?? el.textContent).length;
    const all = size(document.body);
    const main = [...document.querySelectorAll("main, [role=main], article")].find((el) => size(el) > all * 0.4);
    return copy(main || document.body, null, !main);
  }

  function send(content) {
    const doc = document.implementation.createHTMLDocument(document.title);
    const link = doc.createElement("link");
    link.rel = "canonical";
    link.href = location.href;
    doc.head.append(link);
    doc.body.append(doc.importNode(content, true));
    return browser.runtime.sendMessage({ type: "save", html: doc.documentElement.outerHTML });
  }

  function selection() {
    const chosen = getSelection();
    if (!chosen || chosen.isCollapsed) return null;
    const range = chosen.getRangeAt(0);
    let root = range.commonAncestorContainer;
    if (root.nodeType !== Node.ELEMENT_NODE) root = root.parentElement;
    return framed(root, copy(root, range));
  }

  function pick() {
    let target = null;
    const path = [];
    const hint = document.createElement("div");
    hint.id = "nelly-clip-hint";
    hint.textContent = browser.i18n.getMessage("hint");
    hint.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;background:#1f2430;color:#fff;padding:8px 14px;border-radius:8px;font:13px system-ui,sans-serif;pointer-events:none";
    const frame = document.createElement("div");
    frame.style.cssText = "position:fixed;z-index:2147483646;border:2px solid #2f62e0;background:rgba(47,98,224,.12);pointer-events:none";
    document.documentElement.append(frame, hint);
    const mark = () => {
      const r = target.getBoundingClientRect();
      Object.assign(frame.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const stop = () => {
      frame.remove();
      hint.remove();
      for (const [type, handler] of handlers) removeEventListener(type, handler, true);
    };
    const swallow = (e) => (e.preventDefault(), e.stopPropagation());
    const handlers = [
      ["mouseover", (e) => ((target = e.target), (path.length = 0), mark())],
      ["mousedown", swallow],
      ["mouseup", swallow],
      ["scroll", () => target && mark()],
      ["click", (e) => {
        swallow(e);
        const chosen = target || e.target;
        stop();
        send(framed(chosen, copy(chosen))).then(() => toast("saved"));
      }],
      ["keydown", (e) => {
        if (e.key === "Escape") return swallow(e), stop();
        if (!target) return;
        if (e.key === "ArrowUp" && target.parentElement && target !== document.body) (path.push(target), (target = target.parentElement));
        else if (e.key === "ArrowDown" && path.length) target = path.pop();
        else return;
        swallow(e);
        mark();
      }],
    ];
    for (const [type, handler] of handlers) addEventListener(type, handler, true);
  }

  function toast(key) {
    const el = document.createElement("div");
    el.textContent = browser.i18n.getMessage(key);
    el.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#1f2430;color:#fff;padding:8px 14px;border-radius:8px;font:13px system-ui,sans-serif";
    document.documentElement.append(el);
    setTimeout(() => el.remove(), 2500);
  }

  window.nellyClip = async (mode) => {
    if (mode === "pick") return pick(), "saved";
    const content = mode === "selection" ? selection() : wholePage();
    if (!content) return "nothing";
    await send(content);
    return "saved";
  };
  browser.runtime.onMessage.addListener((message) => window.nellyClip(message.mode));
})();
