import { t } from "../i18n";
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key in el && key !== "list") (el as any)[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...(children.filter((c) => c !== null && c !== undefined && c !== false) as (Node | string)[]));
  return el;
}

export const isMac = /Mac/.test(navigator.platform);
/** "Mod+Shift+F" → "⌘⇧F" bzw. "Strg+Umschalt+F" */
export const keyLabel = (k: string) =>
  isMac ? k.replace(/Mod\+/g, "⌘").replace(/Shift\+/g, "⇧").replace(/Alt\+/g, "⌥") : k.replace("Mod", "Strg").replace("Shift", "Umschalt");

export interface MenuItem { label: string; run?: () => unknown; danger?: boolean; hint?: string; separator?: boolean; swatches?: Swatch[]; caption?: boolean; palette?: Palette; style?: string }
/** Farbkarte, die erst auf Wunsch aufklappt. */
export interface Palette { rows: string[][]; pick: (color: string) => unknown }
export interface Swatch { title: string; color: string; active: boolean; run: () => unknown }

export function menu(x: number, y: number, items: (MenuItem | false | null | undefined)[]) {
  document.querySelector(".menu")?.remove();
  const previous = document.activeElement as HTMLElement | null;
  const close = () => {
    el.remove();
    removeEventListener("pointerdown", outside, true);
  };
  const outside = (e: Event) => !el.contains(e.target as Node) && close();
  const el = h("div", { class: "menu", role: "menu" });
  for (const item of items) {
    if (!item) continue;
    if (item.separator) el.append(h("hr"));
    else if (item.palette) {
      const { rows, pick } = item.palette;
      const open = h("button", { role: "menuitem" }, item.label);
      open.onclick = () => {
        const card = h("div", { class: "palette-card" }, ...rows.flatMap((row) => row.map((color) => {
          const cell = h("button", { class: "cell", title: color, "aria-label": color, onclick: () => (close(), pick(color)) });
          cell.style.background = color;
          return cell;
        })));
        card.style.gridTemplateColumns = `repeat(${rows[0].length}, 18px)`;
        // Der Farbwähler des Systems, für jede andere Farbe.
        const own = h("input", { type: "color", "aria-label": t("Eigene Farbe"), onchange: () => (close(), pick(own.value)) });
        open.replaceWith(card, h("label", { class: "own-color" }, t("Eigene Farbe"), own));
        el.style.top = Math.max(4, Math.min(parseFloat(el.style.top), innerHeight - el.offsetHeight - 8)) + "px";
        el.style.left = Math.max(4, Math.min(parseFloat(el.style.left), innerWidth - el.offsetWidth - 8)) + "px";
      };
      el.append(open);
    } else if (item.caption) el.append(h("small", { class: "menu-caption" }, item.label));
    else if (item.swatches)
      el.append(h("div", { class: "swatches", role: "group", "aria-label": item.label }, ...item.swatches.map((s) => {
        const dot = h("button", { role: "menuitemradio", class: "swatch", title: s.title, "aria-label": s.title, "aria-checked": String(s.active), onclick: () => (close(), s.run()) });
        dot.style.setProperty("--mark", s.color);
        return dot;
      })));
    else
      el.append(
        h("button", { role: "menuitem", class: item.danger ? "danger" : "", style: item.style, onclick: () => (close(), item.run?.()) }, item.label, item.hint ? h("kbd", {}, item.hint) : null),
      );
  }
  el.addEventListener("keydown", (e) => {
    const buttons = [...el.querySelectorAll("button")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      close();
      previous?.focus();
    } else if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length].focus();
    else if (e.key === "ArrowUp") buttons[(i - 1 + buttons.length) % buttons.length].focus();
    else return;
    e.preventDefault();
  });
  document.body.append(el);
  el.style.left = Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 8)) + "px";
  el.style.top = Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 8)) + "px";
  el.querySelector("button")?.focus();
  addEventListener("pointerdown", outside, true);
}

export const menuBelow = (anchor: Element, items: Parameters<typeof menu>[2]) => {
  const r = anchor.getBoundingClientRect();
  menu(r.left, r.bottom + 4, items);
};

export function dialog<T>(build: (close: (value: T | null) => void) => Node[], className = ""): Promise<T | null> {
  return new Promise((resolve) => {
    let result: T | null = null;
    const el = h("dialog", { class: className });
    const close = (value: T | null) => {
      result = value;
      el.close();
    };
    el.append(...build(close));
    el.addEventListener("close", () => (el.remove(), resolve(result)));
    document.body.append(el);
    el.showModal();
  });
}

export function ask(title: string, value = "", ok = "OK"): Promise<string | null> {
  const input = h("input", { value, "aria-label": title, spellcheck: false });
  const result = dialog<string>((close) => [
    h("form", { onsubmit: (e: Event) => (e.preventDefault(), close(input.value.trim() || null)) },
      h("h2", {}, title), input,
      h("footer", {}, h("button", { type: "button", onclick: () => close(null) }, t("Abbrechen")), h("button", { class: "primary" }, ok))),
  ]);
  input.select();
  return result;
}

export const confirmBox = async (title: string, text: string, ok = "OK") =>
  (await dialog<boolean>((close) => [
    h("h2", {}, title),
    h("p", {}, text),
    h("footer", {}, h("button", { onclick: () => close(false) }, t("Abbrechen")), h("button", { class: "primary", onclick: () => close(true) }, ok)),
  ])) === true;

let toastTimer = 0;
export function toast(message: string) {
  document.querySelector(".toast")?.remove();
  const el = h("div", { class: "toast", role: "status" }, message);
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), 5000);
}

export function debounce(fn: () => void, ms: number) {
  let timer = 0;
  return Object.assign(
    () => {
      clearTimeout(timer);
      timer = window.setTimeout(fn, ms);
    },
    { cancel: () => clearTimeout(timer) },
  );
}
