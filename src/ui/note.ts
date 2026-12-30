// Die geöffnete Notiz: Laden, automatisches Speichern, Konflikte. Ohne DOM, damit testbar.
import { t } from "../i18n";
import type { Api } from "../core/api";
import { dirOf, titleOf } from "../core/paths";

export interface NoteView {
  /** Aktueller Markdown-Text aus dem Editor. */
  markdown(): string;
  show(content: string): void;
  status(text: string): void;
  conflict(state: { external: string | null } | null): void;
}

export class NoteSession {
  path: string | null = null;
  dirty = false;
  private hash = "";
  private external: { content: string | null; hash: string | null } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private api: () => Api, private view: NoteView) {}

  get inConflict() {
    return this.external !== null;
  }

  /** Alle Vorgänge laufen nacheinander, damit sich Speichern und externe Änderungen nicht überholen. */
  private run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }

  private set(path: string | null, content: string, hash: string) {
    this.path = path;
    this.hash = hash;
    this.dirty = false;
    this.external = null;
    this.view.conflict(null);
    this.view.show(content);
    this.view.status("");
  }

  private async write(): Promise<void> {
    if (!this.path || !this.dirty || this.external) return;
    const content = this.view.markdown();
    this.dirty = false;
    try {
      const result = await this.api().save(this.path, content, this.hash);
      if (result.status === "saved") {
        this.hash = result.hash;
        this.view.status(t("Gespeichert"));
      } else {
        this.dirty = true;
        this.raise(result.content, result.hash);
      }
    } catch (e) {
      this.dirty = true;
      this.view.status(t("Nicht gespeichert: {0}", e));
      throw e;
    }
  }

  private raise(content: string | null, hash: string | null) {
    this.external = { content, hash };
    this.view.status(t("Konflikt – noch nicht gespeichert"));
    this.view.conflict({ external: content });
  }

  changed() {
    if (!this.path) return;
    this.dirty = true;
    if (!this.external) this.view.status(t("Ungespeichert …"));
  }

  save() {
    return this.run(() => this.write());
  }

  /** Speichert offene Änderungen. Bei einem Konflikt entsteht eine Konfliktkopie, nichts geht verloren. */
  private async settle() {
    await this.write();
    if (this.external && this.dirty && this.path) {
      await this.api().create(dirOf(this.path), `${titleOf(this.path)} (Konflikt)`, this.view.markdown());
      this.dirty = false;
    }
  }

  open(path: string) {
    return this.run(async () => {
      await this.settle();
      const note = await this.api().read(path);
      this.set(path, note.content, note.hash);
    });
  }

  close() {
    return this.run(async () => {
      await this.settle();
      this.set(null, "", "");
    });
  }

  /** Vor dem Schließen des Fensters. */
  flush() {
    return this.run(() => this.settle());
  }

  /**
   * Umbenennen oder Verschieben durch die App. Läuft in der Warteschlange: Eingaben währenddessen
   * bleiben im Editor und werden danach unter dem neuen Pfad gespeichert.
   */
  move(job: (path: string) => Promise<string>) {
    return this.run(async () => {
      await this.write();
      if (!this.path) return;
      this.path = await job(this.path);
      const note = await this.api().read(this.path);
      const rewritten = note.hash !== this.hash;
      this.hash = note.hash;
      if (rewritten && !this.dirty) this.view.show(note.content);
    });
  }

  /** Die Datei wird gleich in den Papierkorb gelegt. */
  forget() {
    return this.run(async () => this.set(null, "", ""));
  }

  externalChange() {
    return this.run(async () => {
      if (!this.path) return;
      let note = null;
      try {
        note = await this.api().read(this.path);
      } catch {
        // gelöscht, verschoben oder nicht mehr lesbar
      }
      if (note && note.hash === this.hash) return;
      if (this.dirty || this.external) this.raise(note?.content ?? null, note?.hash ?? null);
      else if (note) {
        this.set(this.path, note.content, note.hash);
        this.view.status(t("Extern geändert – neu geladen"));
      } else this.set(null, "", "");
    });
  }

  resolve(choice: "mine" | "theirs" | "both") {
    return this.run(async () => {
      const external = this.external;
      if (!external || !this.path) return;
      const path = this.path;
      const mine = this.view.markdown();
      if (choice === "mine") {
        if (external.content !== null) await this.api().snapshot(path, external.content);
        this.external = null;
        this.hash = external.hash ?? "";
        const result = await this.api().save(path, mine, external.hash);
        if (result.status === "conflict") return this.raise(result.content, result.hash);
        this.hash = result.hash;
        this.dirty = false;
        this.view.conflict(null);
        this.view.status(t("Gespeichert"));
        return;
      }
      if (choice === "both") await this.api().create(dirOf(path), `${titleOf(path)} (meine Fassung)`, mine);
      else await this.api().snapshot(path, mine);
      try {
        const note = await this.api().read(path);
        this.set(path, note.content, note.hash);
      } catch {
        this.set(null, "", "");
      }
    });
  }
}
