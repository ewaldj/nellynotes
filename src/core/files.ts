// Dateien, die in Notizen stecken.
import { baseName, resolveLink, rewriteLinks } from "./paths";

export const isArchive = (name: string) => /\.(zip|rar|7z|tar|tgz|tbz2?|txz|gz|tar\.bz2|tar\.xz)$/i.test(name);

const escape = (text: string) => text.replace(/[\\`*_[\]<>]/g, "\\$&");

/** Nach dem Umbenennen zeigen die Verweise auf den neuen Namen; ein gleichlautender Linktext zieht mit. */
export function retarget(markdown: string, dir: string, from: string, to: string): string {
  const oldName = baseName(from);
  const labelled = markdown.replace(
    /(^|[^!])\[((?:\\.|[^\\\]\n])*)\](\((<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))+)[^)\n]*\))/g,
    (all, before, label, rest, href) =>
      resolveLink(dir, href.replace(/^<|>$/g, "")) === from && label.replace(/\\(.)/g, "$1") === oldName ? `${before}[${escape(baseName(to))}]${rest}` : all,
  );
  return rewriteLinks(labelled, dir, dir, (target) => (target === from ? to : target));
}
