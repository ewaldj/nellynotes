// Alle Pfade sind relativ zum Notizordner und verwenden "/".
export const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const titleOf = (p: string) => baseName(p).replace(/\.(md|markdown)$/i, "");
export const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

export const isExternal = (href: string) => /^[a-z][a-z0-9+.-]+:/i.test(href) || href.startsWith("#") || href.startsWith("//");

export function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Kodiert nur, was Markdown-Links stören würde; Umlaute bleiben lesbar. */
export const encodeLink = (p: string) => p.replace(/[%\s()<>#?[\]]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));

/** Löst ein Linkziel relativ zum Ordner der Notiz auf; null, wenn es den Notizordner verlässt. */
export function resolveLink(dir: string, href: string): string | null {
  const parts = dir ? dir.split("/") : [];
  for (const part of safeDecode(href.split("#")[0]).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.pop()) return null;
    } else parts.push(part);
  }
  return parts.join("/");
}

export function relativeLink(fromDir: string, target: string) {
  const a = fromDir ? fromDir.split("/") : [];
  const b = target.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

/**
 * Passt relative Links an, wenn Notizen oder Ordner verschoben werden. `moved` bildet alte Ziele auf
 * neue ab. Links, die weiterhin stimmen, und Codeblöcke bleiben unberührt.
 */
export function rewriteLinks(markdown: string, fromDir: string, toDir: string, moved: (target: string) => string = (t) => t): string {
  const move = (href: string) => {
    if (!href || isExternal(href) || href.startsWith("/")) return href;
    const target = resolveLink(fromDir, href);
    if (target === null || resolveLink(toDir, href) === moved(target)) return href;
    const anchor = href.includes("#") ? href.slice(href.indexOf("#")) : "";
    return encodeLink(relativeLink(toDir, moved(target))) + anchor;
  };
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced) return line;
      return line
        .replace(/(\]\()<([^>]*)>/g, (all, a, href) => (move(href) === href ? all : a + move(href)))
        .replace(/(\]\()([^<)\s](?:[^()\s]|\([^()\s]*\))*)/g, (_, a, href) => a + move(href))
        .replace(/(\ssrc=")([^"]*)/g, (_, a, href) => a + move(href))
        .replace(/^(\s{0,3}\[[^\]^]+\]:\s+)(\S+)/, (_, a, href) => a + move(href));
    })
    .join("\n");
}

export const isImage = (name: string) => /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name);
export const mimeOf = (name: string) => {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif" }[ext] ?? "application/octet-stream";
};

/**
 * "[[Titel]]" zur Notiz. Gibt es den Titel mehrfach, steht der Ordner dabei, damit die richtige
 * gemeint ist. Null, wenn der Name Zeichen enthält, die in so einem Link nicht vorkommen dürfen.
 */
export function wikiLinkTo(path: string, all: string[]): string | null {
  const title = titleOf(path);
  if (/[[\]|#]/.test(title)) return null;
  const twice = all.filter((p) => titleOf(p).toLowerCase() === title.toLowerCase()).length > 1;
  const full = path.replace(/\.md$/i, "");
  return twice && full !== title && !/[[\]|#]/.test(full) ? `[[${full}|${title}]]` : `[[${title}]]`;
}
