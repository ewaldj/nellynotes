import { describe, expect, it } from "vitest";
import { isArchive, retarget } from "../src/core/files";

describe("Anhänge", () => {
  it("erkennt Archive", () => {
    for (const name of ["a.zip", "A.ZIP", "b.tar.gz", "c.tgz", "d.tar", "e.rar", "f.7z", "log.gz", "x.tar.xz"]) expect(isArchive(name), name).toBe(true);
    for (const name of ["a.pdf", "zip", "b.zip.txt", "c.docx"]) expect(isArchive(name), name).toBe(false);
  });
  it("zieht Link und Linktext beim Umbenennen mit", () => {
    const md = "[a b.zip](attachments/N/a%20b.zip) [eigener Text](attachments/N/a%20b.zip) [a b.zip](attachments/M/a%20b.zip)";
    expect(retarget(md, "Ordner", "Ordner/attachments/N/a b.zip", "Ordner/attachments/N/neu_1.zip")).toBe(
      "[neu\\_1.zip](attachments/N/neu_1.zip) [eigener Text](attachments/N/neu_1.zip) [a b.zip](attachments/M/a%20b.zip)",
    );
  });
  it("passt auch Bilder und Verweise aus anderen Ordnern an", () => {
    expect(retarget("![bild](../A/attachments/N/x.png)", "B", "A/attachments/N/x.png", "A/attachments/N/y.png")).toBe("![bild](../A/attachments/N/y.png)");
  });
});
