// Command-Palette: Befehle und Notizen per Tastatur.
import { dialog, h } from "./dom";

export interface Command { label: string; hint?: string; detail?: string; run?: () => unknown }

export function palette(placeholder: string, commands: () => Command[]) {
  const all = commands();
  let shown: Command[] = [];
  let index = 0;
  const input = h("input", { placeholder, "aria-label": placeholder, spellcheck: false });
  const results = h("div", { class: "choices", role: "listbox" });
  return dialog<Command>((close) => {
    const render = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = all.filter((c) => words.every((w) => `${c.label} ${c.detail ?? ""}`.toLowerCase().includes(w))).slice(0, 60);
      index = Math.min(index, Math.max(0, shown.length - 1));
      results.replaceChildren(...shown.map((c, i) =>
        h("button", { class: i === index ? "on" : "", role: "option", onclick: () => close(c) }, c.label, h("kbd", {}, c.hint ?? c.detail ?? ""))));
      results.children[index]?.scrollIntoView({ block: "nearest" });
    };
    input.addEventListener("input", () => ((index = 0), render()));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") index = (index + 1) % Math.max(1, shown.length);
      else if (e.key === "ArrowUp") index = (index - 1 + shown.length) % Math.max(1, shown.length);
      else if (e.key === "Enter") return void (e.preventDefault(), shown[index] && close(shown[index]));
      else return;
      e.preventDefault();
      render();
    });
    render();
    return [input, results];
  }, "palette").then((c) => c?.run?.());
}
