// MHTML (.mht/.mhtml): "Einzeldatei-Webseite" aus OneNote, Word oder dem Browser.

export interface Part { type: string; location: string; id: string; bytes: Uint8Array }

/** Jedes Byte wird zu genau einem Zeichen, damit Binärteile unverändert bleiben. */
export function binaryString(bytes: Uint8Array) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}
export const fromBinary = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const fromBase64 = (s: string) => fromBinary(atob(s.replace(/[^A-Za-z0-9+/=]/g, "")));

export function decodeText(bytes: Uint8Array, charset?: string) {
  const declared = charset ?? binaryString(bytes.subarray(0, 4096)).match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1];
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder(declared || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function split(source: string) {
  const end = source.search(/\r?\n\r?\n/);
  const head = (end < 0 ? source : source.slice(0, end)).replace(/\r?\n[ \t]+/g, " ");
  const headers = new Map<string, string>();
  for (const line of head.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, body: end < 0 ? "" : source.slice(end).replace(/^\r?\n\r?\n/, "") };
}

function decodeBody(body: string, encoding: string) {
  if (encoding === "base64") return fromBase64(body);
  if (encoding === "quoted-printable")
    return fromBinary(body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
  return fromBinary(body);
}

export function parseMhtml(bytes: Uint8Array): Part[] {
  const parts: Part[] = [];
  const walk = (source: string, depth: number) => {
    const { headers, body } = split(source);
    const type = headers.get("content-type") ?? "text/plain";
    const boundary = type.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
    if (/^multipart\//i.test(type) && boundary && depth < 5) {
      const pieces = body.split(`--${boundary[1] ?? boundary[2]}`);
      for (const piece of pieces.slice(1)) if (!piece.startsWith("--")) walk(piece.replace(/^\r?\n/, ""), depth + 1);
      return;
    }
    let data = decodeBody(body.replace(/\r?\n$/, ""), (headers.get("content-transfer-encoding") ?? "").toLowerCase());
    // Textteile gleich nach UTF-8 wandeln, der Zeichensatz steht nur in diesem Kopf.
    const charset = type.match(/charset\s*=\s*"?([\w-]+)/i)?.[1];
    if (/^text\/html/i.test(type) && charset) data = new TextEncoder().encode(decodeText(data, charset).replace(/(<meta[^>]+charset\s*=\s*["']?)[\w-]+/i, "$1utf-8"));
    parts.push({
      type: type.split(";")[0].trim().toLowerCase(),
      location: headers.get("content-location") ?? "",
      id: (headers.get("content-id") ?? "").replace(/^<|>$/g, ""),
      bytes: data,
    });
  };
  walk(binaryString(bytes), 0);
  return parts;
}
