import { describe, expect, it } from "vitest";
import { lowlight } from "../src/markdown/schema";

/** Alle eingefärbten Stücke als "klasse:text". */
function marks(language: string | null, code: string): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    const cls = n.properties?.className?.[0];
    if (cls) out.push(`${cls.replace("hljs-", "")}:${n.children.map((c: any) => c.value ?? "").join("")}`);
    n.children?.forEach(walk);
  };
  walk(language ? lowlight.highlight(language, code) : lowlight.highlightAuto(code));
  return out;
}

describe("Codeblock-Einfärbung", () => {
  it("lässt Plain ohne Farben", () => {
    expect(marks(null, "license smart transport off")).toEqual([]);
    expect(marks("plaintext", "if (x) return 1;")).toEqual([]);
  });

  it("färbt Cisco-Konfigurationen", () => {
    const found = marks("cisco", "! Kommentar\ninterface GigabitEthernet0/1\n description Uplink zum Core\n ip address 10.0.0.1 255.255.255.0\n no shutdown\nremark BGP\n deny ip any host 172.16.0.1\n");
    for (const expected of ["comment:! Kommentar", "keyword:interface", "title:GigabitEthernet0/1", "string:Uplink zum Core", "number:10.0.0.1", "addition:no shutdown", "comment:remark BGP", "deletion:deny"])
      expect(found).toContain(expected);
  });
});
