import { t } from "../i18n";
// PDF → HTML. Ein PDF kennt nur Zeichen an Koordinaten; Absätze, Listen und Tabellen werden
// daraus geschätzt. Deshalb wird das Original immer als Anhang aufbewahrt.

export interface Run { text: string; x: number; y: number; width: number; size: number; href?: string }
export interface PdfImage { ref: string; y: number; width: number }
export interface PdfPage { runs: Run[]; images: PdfImage[]; width: number; height: number }

interface Segment { x: number; end: number; runs: Run[] }
interface Line { y: number; size: number; segments: Segment[] }

const BULLET = /^\s*(?:[•◦▪‣●○∙·➢➤*–]|-(?=\s))\s*/;
const NUMBER = /^\s*(\d{1,3})[.)]\s+/;
const textOf = (runs: Run[]) => runs.map((r) => r.text).join("").trim();

/** Zeichenfolgen auf gleicher Höhe zu Zeilen, große Lücken trennen Spalten. */
export function toLines(runs: Run[]): Line[] {
  const rows: Run[][] = [];
  // pdf.js füllt Spaltenabstände mit breiten Leerzeichen; die würden Tabellenspalten verkleben.
  const solid = runs.filter((r) => r.text.trim() || r.width < r.size * 0.8);
  for (const run of solid.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].y - run.y) < Math.max(row[0].size, run.size) * 0.5) row.push(run);
    else rows.push([run]);
  }
  return rows.flatMap((row) => {
    row.sort((a, b) => a.x - b.x);
    const segments: Segment[] = [];
    for (const run of row) {
      const last = segments[segments.length - 1];
      const gap = last ? run.x - last.end : 0;
      // Ein Aufzählungszeichen steht oft mit großem Abstand vor seinem Text.
      const marker = last && /^([•◦▪‣●○∙·➢➤*–-]|\d{1,3}[.)])$/.test(textOf(last.runs));
      if (last && (marker || gap < run.size * 1.2)) {
        if (gap > run.size * 0.18 && !/\s$/.test(last.runs[last.runs.length - 1].text) && !/^\s/.test(run.text))
          last.runs.push({ ...run, text: " ", href: undefined });
        last.runs.push(run);
        last.end = Math.max(last.end, run.x + run.width);
      } else if (run.text.trim()) segments.push({ x: run.x, end: run.x + run.width, runs: [run] });
    }
    return segments.length ? [{ y: row[0].y, size: Math.max(...row.map((r) => r.size)), segments }] : [];
  });
}

function bodySize(lines: Line[]) {
  const count = new Map<number, number>();
  for (const l of lines) for (const s of l.segments) for (const r of s.runs) {
    const size = Math.round(r.size * 2) / 2;
    count.set(size, (count.get(size) ?? 0) + r.text.length);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 11;
}

function append(doc: Document, parent: Element, runs: Run[]) {
  for (const run of runs) {
    if (run.href) {
      const last = parent.lastElementChild;
      if (last && parent.lastChild === last && last.tagName === "A" && last.getAttribute("href") === run.href) last.append(run.text);
      else {
        const a = doc.createElement("a");
        a.setAttribute("href", run.href);
        a.textContent = run.text;
        parent.append(a);
      }
    } else parent.append(run.text);
  }
}

/** Zeilen eines Absatzes verbinden; Silbentrennung am Zeilenende auflösen. */
function join(doc: Document, parent: Element, runs: Run[]) {
  const before = parent.textContent ?? "";
  if (before) {
    if (/\p{L}-$/u.test(before) && /^\p{Ll}/u.test(textOf(runs))) {
      const last = parent.lastChild!;
      last.textContent = last.textContent!.slice(0, -1);
    } else parent.append(" ");
  }
  append(doc, parent, runs);
}

/** Aufeinanderfolgende mehrspaltige Zeilen als Tabelle. Liefert die Zahl verbrauchter Zeilen. */
function table(doc: Document, lines: Line[], start: number, body: number, out: Element): number {
  if (lines[start].segments.length < 2) return 0;
  const columns: number[] = lines[start].segments.map((s) => s.x);
  const column = (x: number) => {
    let best = -1;
    for (const [i, c] of columns.entries()) if (Math.abs(c - x) < body * 2.5 && (best < 0 || Math.abs(c - x) < Math.abs(columns[best] - x))) best = i;
    return best;
  };
  let end = start + 1;
  let multi = 1;
  for (; end < lines.length; end++) {
    const line = lines[end];
    if (line.y - lines[end - 1].y > body * 4) break;
    if (line.segments.length >= 2) {
      multi++;
      for (const s of line.segments) if (column(s.x) < 0) columns.push(s.x);
      columns.sort((a, b) => a - b);
    } else if (column(line.segments[0].x) < 0) break;
    // Einzelne Zeile in der ersten Spalte nach größerem Abstand: normaler Text nach der Tabelle.
    else if (column(line.segments[0].x) === 0 && line.y - lines[end - 1].y > body * 1.9) break;
  }
  if (multi < 2) return 0;

  // Zwei lange Textspalten sind ein Spaltensatz und keine Tabelle.
  const used = lines.slice(start, end);
  const lengths = used.flatMap((l) => l.segments.map((s) => textOf(s.runs).length));
  if (columns.length === 2 && lengths.reduce((a, b) => a + b, 0) / lengths.length > 38) {
    for (const c of [0, 1]) {
      const p = doc.createElement("p");
      for (const l of used) for (const s of l.segments) if (column(s.x) === c) join(doc, p, s.runs);
      out.append(p);
    }
    return end - start;
  }

  // Zeilen mit kleinem Abstand gehören zur selben Tabellenzeile (umgebrochener Zellentext).
  const gaps = used.slice(1).map((l, i) => l.y - used[i].y);
  const smallest = Math.min(...gaps);
  const wrapLimit = Math.max(smallest, body) * 1.3;
  const uniform = Math.max(...gaps) - smallest < body * 0.3;
  const rows: Segment[][][] = [];
  used.forEach((line, i) => {
    const gap = i ? line.y - used[i - 1].y : Infinity;
    const startsRow = !rows.length || gap > wrapLimit || (uniform && line.segments.some((s) => column(s.x) === 0));
    if (startsRow) rows.push(columns.map(() => []));
    for (const s of line.segments) rows[rows.length - 1][column(s.x)].push(s);
  });

  const el = doc.createElement("table");
  for (const [r, row] of rows.entries()) {
    const tr = doc.createElement("tr");
    for (const cell of row) {
      const td = doc.createElement(r === 0 ? "th" : "td");
      for (const s of cell) join(doc, td, s.runs);
      tr.append(td);
    }
    el.append(tr);
  }
  out.append(el);
  return end - start;
}

/** Kopf- und Fußzeilen, die sich auf den Seiten wiederholen, sowie Seitenzahlen entfernen. */
function withoutMargins(pages: PdfPage[], lines: Line[][]) {
  const key = (l: Line) => l.segments.map((s) => textOf(s.runs)).join(" ").replace(/\d+/g, "#");
  const inMargin = (l: Line, p: number) => l.y < pages[p].height * 0.08 || l.y > pages[p].height * 0.92;
  const seen = new Map<string, number>();
  lines.forEach((page, p) => page.filter((l) => inMargin(l, p)).forEach((l) => seen.set(key(l), (seen.get(key(l)) ?? 0) + 1)));
  return lines.map((page, p) => page.filter((l) => !inMargin(l, p) || !(/^(seite |page )?#( ?(\/|von|of) ?#)?$/i.test(key(l)) || (pages.length > 2 && seen.get(key(l))! > pages.length / 2))));
}

export function pdfToBody(doc: Document, pages: PdfPage[]): HTMLElement {
  const body = doc.createElement("body");
  const all = withoutMargins(pages, pages.map((p) => toLines(p.runs)));
  const size = bodySize(all.flat());

  all.forEach((lines, p) => {
    const images = [...pages[p].images].sort((a, b) => a.y - b.y);
    const picturesUpTo = (y: number) => {
      while (images.length && images[0].y <= y) {
        const image = images.shift()!;
        const paragraph = doc.createElement("p");
        const img = doc.createElement("img");
        img.setAttribute("src", image.ref);
        img.setAttribute("width", String(image.width));
        paragraph.append(img);
        body.append(paragraph);
        open = null;
      }
    };
    /** Der zuletzt begonnene Absatz oder Listenpunkt, der noch fortgesetzt werden kann. */
    let open: { el: Element; y: number; end: number; size: number; x: number } | null = null;
    const right = Math.max(pages[p].width * 0.75, ...lines.flatMap((l) => l.segments.map((s) => s.end)));

    for (let i = 0; i < lines.length; ) {
      const line = lines[i];
      picturesUpTo(line.y);
      const used = table(doc, lines, i, size, body);
      if (used) {
        i += used;
        open = null;
        continue;
      }
      const runs = line.segments.flatMap((s, n) => (n ? [{ ...s.runs[0], text: " ", href: undefined }, ...s.runs] : s.runs));
      const text = textOf(runs);
      const x = line.segments[0].x;
      const ratio = line.size / size;
      const bullet = text.match(BULLET);
      const number = text.match(NUMBER);
      // Fortsetzung nur, wenn das erste Wort nicht mehr in die vorige Zeile gepasst hätte.
      const firstWord = text.split(/\s/)[0].length * line.size * 0.55;
      const close: boolean = !!open && line.y - open.y < line.size * 1.75 && Math.abs(line.size - open.size) < 1 && open.end + firstWord > right - line.size * 2;

      if (ratio >= 1.18 && text.length < 160) {
        const tag = ratio >= 1.6 ? "H1" : ratio >= 1.35 ? "H2" : "H3";
        if (close && open!.el.tagName === tag) join(doc, open!.el, runs);
        else body.append((open = { el: doc.createElement(tag), y: 0, end: 0, size: line.size, x }).el), append(doc, open.el, runs);
      } else if (bullet || number) {
        const tag = bullet ? "UL" : "OL";
        let list = body.lastElementChild;
        if (list?.tagName !== tag) {
          list = doc.createElement(tag);
          if (number) list.setAttribute("start", number[1]);
          body.append(list);
        }
        const item = doc.createElement("li");
        const paragraph = doc.createElement("p");
        let skip = (bullet ?? number)![0].trimStart().length;
        for (const run of runs) {
          const value = run.text;
          const cut = Math.min(skip, value.length);
          skip -= cut;
          if (value.length > cut) append(doc, paragraph, [{ ...run, text: value.slice(cut) }]);
        }
        paragraph.normalize();
        if (paragraph.firstChild?.nodeType === 3) paragraph.firstChild.textContent = paragraph.firstChild.textContent!.trimStart();
        item.append(paragraph);
        list.append(item);
        open = { el: paragraph, y: 0, end: 0, size: line.size, x };
      } else if (close && /^(P)$/.test(open!.el.tagName) && (open!.el.parentElement?.tagName !== "LI" || x > open!.x + 2)) {
        join(doc, open!.el, runs);
      } else {
        const paragraph = doc.createElement("p");
        append(doc, paragraph, runs);
        body.append(paragraph);
        open = { el: paragraph, y: 0, end: 0, size: line.size, x };
      }
      open!.y = line.y;
      open!.end = line.segments[line.segments.length - 1].end;
      i++;
    }
    picturesUpTo(Infinity);
  });
  return body;
}

// ---------------------------------------------------------------- Lesen mit pdf.js

export interface PdfContent {
  pages: PdfPage[];
  images: Map<string, Uint8Array>;
}

const png = (canvas: HTMLCanvasElement) =>
  new Promise<Uint8Array>((resolve, reject) =>
    canvas.toBlob((b) => (b ? b.arrayBuffer().then((a) => resolve(new Uint8Array(a))) : reject(new Error(t("Bild nicht lesbar")))), "image/png"));

async function pictureBytes(source: any): Promise<Uint8Array | null> {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  if (source.bitmap) context.drawImage(source.bitmap, 0, 0);
  else if (source.data) {
    const rgba = new Uint8ClampedArray(source.width * source.height * 4);
    const step = source.data.length / (source.width * source.height);
    if (step !== 3 && step !== 4) return null;
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += step) {
      rgba.set(source.data.subarray(j, j + 3), i);
      rgba[i + 3] = step === 4 ? source.data[j + 3] : 255;
    }
    context.putImageData(new ImageData(rgba, source.width, source.height), 0, 0);
  } else return null;
  return png(canvas);
}

const multiply = (a: number[], b: number[]) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

/** `ops` ist pdfjs.OPS; `withImages` ist in Tests ohne Canvas abgeschaltet. */
export async function readPdf(pdf: any, ops: any, withImages = true): Promise<PdfContent> {
  const pages: PdfPage[] = [];
  const images = new Map<string, Uint8Array>();
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const links = (await page.getAnnotations()).filter((a: any) => a.subtype === "Link" && /^(https?|mailto):/i.test(a.url ?? ""));
    const content = await page.getTextContent();
    const runs: Run[] = content.items.flatMap((item: any) => {
      if (!item.str) return [];
      const [, , c, d, e, f] = item.transform;
      const [x, y] = viewport.convertToViewportPoint(e, f);
      // Nur verlinken, wenn der Link den größten Teil der Zeichenfolge abdeckt.
      const link = links.find((a: any) => {
        const [x1, y1, x2, y2] = a.rect;
        return Math.min(x2, e + item.width) - Math.max(x1, e) > item.width * 0.6 && f + 2 >= y1 && f + 2 <= y2;
      });
      return [{ text: item.str, x, y, width: item.width, size: Math.hypot(c, d) || 10, href: link?.url }];
    });
    const found: PdfImage[] = [];

    if (withImages && !textOf(runs)) {
      // Gescannte Seite: als Bild übernehmen.
      const scaled = page.getViewport({ scale: 2 });
      const canvas = document.createElement("canvas");
      canvas.width = scaled.width;
      canvas.height = scaled.height;
      await page.render({ canvas, viewport: scaled }).promise;
      images.set(`pdf:seite-${n}`, await png(canvas));
      found.push({ ref: `pdf:seite-${n}`, y: 0, width: Math.round(viewport.width) });
    } else if (withImages) {
      const list = await page.getOperatorList();
      let matrix = [1, 0, 0, 1, 0, 0];
      const stack: number[][] = [];
      for (let i = 0; i < list.fnArray.length; i++) {
        const fn = list.fnArray[i];
        const args = list.argsArray[i];
        if (fn === ops.save) stack.push(matrix);
        else if (fn === ops.restore) matrix = stack.pop() ?? matrix;
        else if (fn === ops.transform) matrix = multiply(matrix, args);
        else if (fn === ops.paintImageXObject) {
          const id: string = args[0];
          const store = id.startsWith("g_") ? page.commonObjs : page.objs;
          const source: any = await new Promise((resolve) => store.get(id, resolve));
          const width = Math.hypot(matrix[0], matrix[1]);
          // Winzige Grafiken sind meist Aufzählungszeichen oder Schmuck.
          if (!source || width < 24 || Math.hypot(matrix[2], matrix[3]) < 24) continue;
          const bytes = await pictureBytes(source).catch(() => null);
          if (!bytes) continue;
          const ref = `pdf:${n}-${found.length + 1}`;
          images.set(ref, bytes);
          const [, top] = viewport.convertToViewportPoint(matrix[4] + matrix[2], matrix[5] + matrix[3]);
          found.push({ ref, y: top, width: Math.round(width * (96 / 72)) });
        }
      }
    }
    pages.push({ runs, images: found, width: viewport.width, height: viewport.height });
  }
  return { pages, images };
}
