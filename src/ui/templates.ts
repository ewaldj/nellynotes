// Mitgelieferte Vorlagen: zum Festhalten von Anleitungen und Wissen. In der App anpassbar.
import { lang } from "../i18n";

export interface BuiltIn {
  name: string;
  title: string;
  body: string;
  /** Namen in allen Sprachen: eine angepasste Fassung gilt nach einem Sprachwechsel weiter. */
  names: string[];
}

type Text = Omit<BuiltIn, "names">;

const EN: Text[] = [
  { name: "How-to", title: "New how-to", body: "**Purpose:** \n\n**Applies to:** \n\n**As of:** {{date}}\n\n## Requirements\n\n- \n\n## Steps\n\n1. \n\n```\n\n```\n\n## Verify\n\n\n\n## If something goes wrong\n\n\n\n## Sources\n\n- \n" },
  { name: "Information", title: "New information", body: "**In short:** \n\n**As of:** {{date}}\n\n## Details\n\n\n\n## Values to look up\n\n| Name | Value |\n| --- | --- |\n|  |  |\n\n## Sources\n\n- \n" },
  { name: "Problem & solution", title: "New problem", body: "**Affects:** \n\n**As of:** {{date}}\n\n## Symptom\n\n\n\n## Cause\n\n\n\n## Solution\n\n1. \n\n```\n\n```\n\n## Verify\n\n\n" },
];

const DE: Text[] = [
  { name: "Anleitung", title: "Neue Anleitung", body: "**Zweck:** \n\n**Gilt für:** \n\n**Stand:** {{datum}}\n\n## Voraussetzungen\n\n- \n\n## Schritte\n\n1. \n\n```\n\n```\n\n## Prüfen\n\n\n\n## Falls etwas schiefgeht\n\n\n\n## Quellen\n\n- \n" },
  { name: "Information", title: "Neue Information", body: "**Kurz gesagt:** \n\n**Stand:** {{datum}}\n\n## Details\n\n\n\n## Werte zum Nachschlagen\n\n| Bezeichnung | Wert |\n| --- | --- |\n|  |  |\n\n## Quellen\n\n- \n" },
  { name: "Problem & Lösung", title: "Neues Problem", body: "**Betrifft:** \n\n**Stand:** {{datum}}\n\n## Symptom\n\n\n\n## Ursache\n\n\n\n## Lösung\n\n1. \n\n```\n\n```\n\n## Prüfen\n\n\n" },
];

export const TEMPLATES: BuiltIn[] = (lang === "de" ? DE : EN).map((template, i) => ({ ...template, names: [EN[i].name, DE[i].name] }));
