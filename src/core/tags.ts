// Tags stehen als "#wort" im Notiztext (oder im Frontmatter). Die Regeln entsprechen src-tauri/src/search.rs.

const CHAR = "\\p{L}\\p{N}_/\\-";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const fence = (line: string) => /^\s*(```|~~~)/.test(line);
const unquote = (s: string) => s.trim().replace(/^["'#]+|["'#]+$/g, "");
const ONLY_TAGS = new RegExp(`^\\s*(#[${CHAR}]+\\s*)+$`, "u");

/** Macht aus einer Eingabe einen gültigen Tag-Namen, oder null. */
export function tagName(input: string): string | null {
  const name = input.trim().replace(/^#+/, "").replace(/\s+/g, "-").replace(new RegExp(`[^${CHAR}]`, "gu"), "");
  return /\p{L}/u.test(name) ? name : null;
}

interface Parts { lines: string[]; body: number; eol: string }

function split(markdown: string): Parts {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  let body = 0;
  if (lines[0]?.replace(/^\uFEFF/, "") === "---") {
    const end = lines.findIndex((l, i) => i > 0 && (l === "---" || l === "..."));
    body = end + 1;
  }
  return { lines, body, eol };
}

export function addTag(markdown: string, tag: string): string {
  const { lines, body, eol } = split(markdown);
  const open = lines.slice(body).filter(fence).length % 2 === 1;
  let last = lines.length - 1;
  while (last >= body && !lines[last].trim()) last--;

  // In einem nicht geschlossenen Codeblock wäre der Tag keiner: dann an den Anfang.
  if (open) lines.splice(body, 0, `#${tag}`, "");
  else if (last >= body && ONLY_TAGS.test(lines[last])) lines[last] = `${lines[last].trimEnd()} #${tag}`;
  else if (last >= body) lines.splice(last + 1, lines.length, "", `#${tag}`, "");
  else lines.splice(body, lines.length, `#${tag}`, "");
  return lines.join(eol);
}

function removeFromFrontmatter(lines: string[], end: number, tag: string) {
  const same = (s: string) => unquote(s).toLowerCase() === tag.toLowerCase();
  let list = false;
  for (let i = 1; i < end - 1; i++) {
    const m = lines[i].match(/^tags:(.*)$/);
    if (m) {
      const value = m[1].trim();
      list = !value;
      if (!value) continue;
      const bracket = value.startsWith("[");
      const items = value.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
      if (!items.some(same)) continue;
      const rest = items.filter((s) => !same(s)).join(", ");
      lines[i] = bracket ? `tags: [${rest}]` : `tags: ${rest}`.trimEnd();
    } else if (list && /^\s*- /.test(lines[i])) {
      if (same(lines[i].replace(/^\s*- /, ""))) lines[i] = "\0";
    } else list = false;
  }
}

/**
 * Steht der Tag in einer reinen Tag-Zeile, verschwindet er ganz. Mitten im Satz fällt nur das "#"
 * weg, damit kein Wort verloren geht.
 */
export function removeTag(markdown: string, tag: string): string {
  const { lines, body, eol } = split(markdown);
  if (body) removeFromFrontmatter(lines, body, tag);
  const found = new RegExp(`(^|\\s)#${escape(tag)}(?![${CHAR}])`, "giu");
  let code = false;
  for (let i = body; i < lines.length; i++) {
    if (fence(lines[i])) code = !code;
    if (code || fence(lines[i])) continue;
    const only = ONLY_TAGS.test(lines[i]);
    // Ungerade Abschnitte zwischen Backticks sind Code und bleiben unberührt.
    const next = lines[i].split("`").map((part, n) => (n % 2 ? part : part.replace(found, (all, space) => (only ? space : all.replace("#", ""))))).join("`");
    if (next === lines[i]) continue;
    if (only && !next.trim()) {
      lines[i] = "\0";
      // Die Leerzeile davor gehörte zum entfernten Absatz.
      if (i > body && lines[i - 1] === "") lines[i - 1] = "\0";
    } else lines[i] = only ? next.trim() : next;
  }
  const kept = lines.filter((l) => l !== "\0");
  if (markdown.endsWith("\n") && kept[kept.length - 1] !== "") kept.push("");
  return kept.join(eol);
}
