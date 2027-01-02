//! Dateiverwaltung: alle Pfade sind relativ zum Notizordner und verwenden "/".

use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::crypto::{Keys, KEY_FILE, SUFFIX};

pub const META: &str = ".notizen";
const HISTORY_INTERVAL_MS: u128 = 5 * 60 * 1000;
const HISTORY_MAX: usize = 50;
const BACKUP_PREFIX: &str = "Notizen-Sicherung-";

pub type Result<T> = std::result::Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

pub fn hash(bytes: &[u8]) -> String {
    let mut h = DefaultHasher::new();
    bytes.hash(&mut h);
    format!("{:016x}-{}", h.finish(), bytes.len())
}

/// Ersetzt Zeichen, die unter Windows oder macOS in Dateinamen nicht erlaubt sind.
pub fn sanitize(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '-' } else { c })
        .collect();
    let mut s = cleaned.trim().trim_start_matches('.').trim_end_matches(['.', ' ']).to_string();
    // Die meisten Dateisysteme begrenzen Namen auf 255 Byte.
    while s.len() > 200 {
        s.pop();
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if reserved {
        s = format!("_{s}");
    }
    if s.is_empty() {
        s = "Unbenannt".into();
    }
    s
}

#[derive(Debug, Serialize)]
pub struct Note {
    pub content: String,
    pub hash: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum SaveResult {
    Saved { hash: String },
    /// Die Datei wurde außerhalb geändert oder gelöscht; es wurde nichts überschrieben.
    Conflict { content: Option<String>, hash: Option<String> },
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TrashItem {
    pub id: String,
    /// Leer bei einem Eintrag vom Aufräumen, der nur Anhänge enthält.
    pub original: String,
    pub deleted: u128,
    /// Mitgenommene Anhänge, mit ihrem Platz im Notizordner.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Version {
    pub id: String,
    pub time: u128,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct Vault {
    pub root: PathBuf,
    /// Höchstzahl alter Fassungen je Notiz.
    pub keep: usize,
    /// Nur bei entsperrten, verschlüsselten Ordnern gesetzt.
    pub keys: Option<Keys>,
}

impl Vault {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(&root).map_err(err)?;
        let root = root.canonicalize().map_err(err)?;
        Ok(Vault { root, keep: HISTORY_MAX, keys: None })
    }

    /// Wandelt einen relativen Pfad in einen absoluten um und verhindert Ausbrüche.
    pub fn abs(&self, rel: &str) -> Result<PathBuf> {
        let p = Path::new(rel);
        if p.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
            return Err(format!("Ungültiger Pfad: {rel}"));
        }
        let full = self.root.join(p);
        // Auch über symbolische Links darf der Notizordner nicht verlassen werden.
        let mut probe = full.as_path();
        while !probe.exists() {
            probe = probe.parent().ok_or("Ungültiger Pfad")?;
        }
        if !probe.canonicalize().map_err(err)?.starts_with(&self.root) {
            return Err(format!("Pfad liegt außerhalb des Notizordners: {rel}"));
        }
        Ok(full)
    }

    // ---- Lesen und Schreiben ----
    // Alle Pfade oben sind "logisch" (Notiz.md). Verschlüsselt liegt die Datei als Notiz.md.age da.

    pub fn encrypted(&self) -> bool {
        self.root.join(KEY_FILE).is_file()
    }

    pub fn locked(&self) -> bool {
        self.encrypted() && self.keys.is_none()
    }

    /// Die Datei oder der Ordner, wie er auf der Platte liegt (oder liegen würde).
    pub fn file(&self, rel: &str) -> Result<PathBuf> {
        let plain = self.abs(rel)?;
        if self.keys.is_none() || plain.is_dir() {
            return Ok(plain);
        }
        let sealed = self.abs(&format!("{rel}{SUFFIX}"))?;
        Ok(if sealed.is_file() || (!plain.exists() && encrypts(rel)) { sealed } else { plain })
    }

    pub fn read_file(&self, rel: &str) -> Result<Vec<u8>> {
        let path = self.file(rel)?;
        let bytes = fs::read(&path).map_err(err)?;
        match &self.keys {
            Some(keys) if path != self.abs(rel)? => keys.decrypt(&bytes),
            _ => Ok(bytes),
        }
    }

    /// Schreibt atomar, in einem verschlüsselten Ordner verschlüsselt.
    pub fn store(&self, rel: &str, bytes: &[u8]) -> Result<()> {
        if self.locked() {
            return Err("Der Notizordner ist gesperrt.".into());
        }
        let plain = self.abs(rel)?;
        match &self.keys {
            Some(keys) if encrypts(rel) => {
                Self::write_atomic(&self.abs(&format!("{rel}{SUFFIX}"))?, &keys.encrypt(bytes)?)?;
                if plain.is_file() {
                    fs::remove_file(plain).map_err(err)?;
                }
                Ok(())
            }
            _ => Self::write_atomic(&plain, bytes),
        }
    }

    /// Alle Dateien des Ordners, ohne Verknüpfungen, Zwischendateien und versteckte Dinge.
    fn all_files(&self) -> Result<Vec<String>> {
        let mut out = Vec::new();
        let mut pending = vec![self.root.clone()];
        while let Some(folder) = pending.pop() {
            for entry in fs::read_dir(&folder).map_err(err)? {
                let entry = entry.map_err(err)?;
                let name = entry.file_name().to_string_lossy().into_owned();
                let kind = entry.file_type().map_err(err)?;
                if kind.is_symlink() || (name.starts_with('.') && name != META) {
                    continue;
                }
                if kind.is_dir() {
                    pending.push(entry.path());
                } else {
                    out.push(self.rel(&entry.path()).ok_or("Ungültiger Pfad")?);
                }
            }
        }
        out.sort();
        Ok(out)
    }

    /// Ersetzt `from` durch `to` und prüft vor dem Löschen, dass sich alles zurücklesen lässt.
    fn replace(from: &Path, to: &Path, bytes: &[u8], check: impl Fn(&[u8]) -> Result<Vec<u8>>, expected: &[u8]) -> Result<()> {
        let modified = fs::metadata(from).and_then(|m| m.modified()).map_err(err)?;
        Self::write_atomic(to, bytes)?;
        if check(&fs::read(to).map_err(err)?)? != expected {
            let _ = fs::remove_file(to);
            return Err(format!("Prüfung fehlgeschlagen: {}", from.display()));
        }
        // Das Änderungsdatum bleibt, sonst stimmt die Sortierung nicht mehr.
        if let Ok(file) = fs::OpenOptions::new().write(true).open(to) {
            let _ = file.set_modified(modified);
        }
        fs::remove_file(from).map_err(err)
    }

    /// Verschlüsselt alles, was noch offen daliegt. Kann nach einer Unterbrechung erneut laufen.
    /// Liefert (verschlüsselt, andere Dateien, die offen bleiben).
    pub fn encrypt_all(&self) -> Result<(usize, usize)> {
        let keys = self.keys.as_ref().ok_or("Der Notizordner ist gesperrt.")?;
        let (mut done, mut other) = (0, 0);
        for rel in self.all_files()? {
            if rel == KEY_FILE || rel.ends_with(SUFFIX) {
                continue;
            }
            if !encrypts(&rel) {
                if !rel.starts_with(META) {
                    other += 1;
                }
                continue;
            }
            let mut plain = self.abs(&rel)?;
            let bytes = fs::read(&plain).map_err(err)?;
            let mut sealed = self.abs(&format!("{rel}{SUFFIX}"))?;
            if sealed.is_file() {
                if keys.decrypt(&fs::read(&sealed).map_err(err)?)? == bytes {
                    fs::remove_file(&plain).map_err(err)?;
                    continue;
                }
                // Zwei verschiedene Fassungen: beide behalten.
                let free = Self::unique(plain.parent().ok_or("Ungültiger Pfad")?, &file_name(&plain)?);
                fs::rename(&plain, &free).map_err(err)?;
                plain = free;
                sealed = with_suffix(&plain);
            }
            Self::replace(&plain, &sealed, &keys.encrypt(&bytes)?, |b| keys.decrypt(b), &bytes)?;
            done += 1;
        }
        Ok((done, other))
    }

    /// Entschlüsselt alles und entfernt erst danach den Schlüssel.
    pub fn decrypt_all(&mut self) -> Result<usize> {
        let keys = self.keys.clone().ok_or("Der Notizordner ist gesperrt.")?;
        let mut done = 0;
        for rel in self.all_files()? {
            let Some(logical) = rel.strip_suffix(SUFFIX) else { continue };
            if rel == KEY_FILE || !encrypts(logical) {
                continue;
            }
            let sealed = self.abs(&rel)?;
            let bytes = fs::read(&sealed).map_err(err)?;
            if keys.is_foreign(&bytes) {
                continue;
            }
            let content = keys.decrypt(&bytes)?;
            let mut plain = self.abs(logical)?;
            if plain.exists() {
                if fs::read(&plain).map_err(err)? == content {
                    fs::remove_file(&sealed).map_err(err)?;
                    continue;
                }
                let dir = plain.parent().ok_or("Ungültiger Pfad")?;
                // "unique" hielte auch die verschlüsselte Datei selbst für belegt.
                let name = file_name(&plain)?;
                let (stem, ext) = name.rsplit_once('.').map(|(s, e)| (s.to_string(), format!(".{e}"))).unwrap_or((name.clone(), String::new()));
                plain = (2..).map(|n| dir.join(format!("{stem} {n}{ext}"))).find(|p| !p.exists()).ok_or("Ungültiger Pfad")?;
            }
            Self::replace(&sealed, &plain, &content, |b| Ok(b.to_vec()), &content)?;
            done += 1;
        }
        fs::remove_file(self.root.join(KEY_FILE)).map_err(err)?;
        self.keys = None;
        Ok(done)
    }

    pub fn rel(&self, abs: &Path) -> Option<String> {
        let r = abs.strip_prefix(&self.root).ok()?;
        Some(r.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
    }

    pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
        let dir = path.parent().ok_or("Ungültiger Pfad")?;
        fs::create_dir_all(dir).map_err(err)?;
        let mut tmp = tempfile::Builder::new().prefix(".tmp-").tempfile_in(dir).map_err(err)?;
        tmp.write_all(bytes).map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        match fs::metadata(path) {
            Ok(m) => {
                let _ = tmp.as_file().set_permissions(m.permissions());
            }
            Err(_) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = tmp.as_file().set_permissions(fs::Permissions::from_mode(0o644));
                }
            }
        }
        tmp.persist(path).map_err(err)?;
        Ok(())
    }

    /// Freier Name in `dir`: "Name.md", "Name 2.md", …
    pub fn unique(dir: &Path, file_name: &str) -> PathBuf {
        let p = Path::new(file_name);
        let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let mut candidate = dir.join(file_name);
        let mut n = 2;
        while candidate.exists() || with_suffix(&candidate).exists() {
            candidate = dir.join(format!("{stem} {n}{ext}"));
            n += 1;
        }
        candidate
    }

    pub fn read(&self, rel: &str) -> Result<Note> {
        let bytes = self.read_file(rel)?;
        let hash = hash(&bytes);
        // Kein verlustbehaftetes Dekodieren: sonst würde Speichern die Datei beschädigen.
        let content = String::from_utf8(bytes)
            .map_err(|_| "Die Datei ist nicht UTF-8-kodiert und wird deshalb nicht geöffnet.")?;
        Ok(Note { content, hash })
    }

    pub fn save(&self, rel: &str, content: &str, base: Option<&str>) -> Result<SaveResult> {
        if self.file(rel)?.exists() {
            let old = self.read_file(rel)?;
            let current = hash(&old);
            if old == content.as_bytes() {
                return Ok(SaveResult::Saved { hash: current });
            }
            if base != Some(current.as_str()) {
                return Ok(SaveResult::Conflict { content: String::from_utf8(old).ok(), hash: Some(current) });
            }
            self.snapshot(rel, &old, false)?;
        } else if base.is_some() {
            return Ok(SaveResult::Conflict { content: None, hash: None });
        }
        self.store(rel, content.as_bytes())?;
        Ok(SaveResult::Saved { hash: hash(content.as_bytes()) })
    }

    pub fn create(&self, folder: &str, title: &str, content: &str) -> Result<String> {
        let dir = self.abs(folder)?;
        fs::create_dir_all(&dir).map_err(err)?;
        let path = Self::unique(&dir, &format!("{}.md", sanitize(title)));
        let rel = self.rel(&path).ok_or("Ungültiger Pfad")?;
        self.store(&rel, content.as_bytes())?;
        Ok(rel)
    }

    // ---- Verlauf ----

    fn history_dir(&self, rel: &str) -> PathBuf {
        self.root.join(META).join("history").join(rel)
    }

    pub fn snapshot(&self, rel: &str, bytes: &[u8], force: bool) -> Result<()> {
        let dir = format!("{META}/history/{rel}");
        let mut versions = self.history(rel)?;
        if let Some(last) = versions.first() {
            if self.read_file(&format!("{dir}/{}", last.id)).map(|b| b == bytes).unwrap_or(false) {
                return Ok(());
            }
            if !force && now_ms().saturating_sub(last.time) < HISTORY_INTERVAL_MS {
                return Ok(());
            }
        }
        let mut t = now_ms();
        while self.file(&format!("{dir}/{t}.md"))?.exists() {
            t += 1;
        }
        self.store(&format!("{dir}/{t}.md"), bytes)?;
        while versions.len() >= self.keep.max(1) {
            if let Some(v) = versions.pop() {
                let _ = fs::remove_file(self.file(&format!("{dir}/{}", v.id))?);
            }
        }
        Ok(())
    }

    /// Neueste zuerst.
    pub fn history(&self, rel: &str) -> Result<Vec<Version>> {
        self.abs(rel)?;
        let mut out = Vec::new();
        if let Ok(entries) = fs::read_dir(self.history_dir(rel)) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let id = name.strip_suffix(SUFFIX).unwrap_or(&name).to_string();
                if let Some(time) = id.strip_suffix(".md").and_then(|s| s.parse().ok()) {
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    out.push(Version { id, time, size });
                }
            }
        }
        out.sort_by(|a, b| b.time.cmp(&a.time));
        Ok(out)
    }

    pub fn history_read(&self, rel: &str, id: &str) -> Result<String> {
        self.abs(rel)?;
        if id.contains(['/', '\\']) || id.contains("..") {
            return Err("Ungültige Fassung".into());
        }
        String::from_utf8(self.read_file(&format!("{META}/history/{rel}/{id}"))?).map_err(err)
    }

    fn move_history(&self, from: &str, to: &str) {
        let src = self.history_dir(from);
        let dst = self.history_dir(to);
        if src.exists() && !dst.exists() {
            if let Some(p) = dst.parent() {
                let _ = fs::create_dir_all(p);
            }
            let _ = fs::rename(src, dst);
        }
    }

    // ---- Verschieben ----

    /// Benennt eine Notiz oder einen Ordner um bzw. verschiebt sie, ohne etwas zu überschreiben.
    pub fn relocate(&self, from: &str, folder: &str, name: &str) -> Result<String> {
        let src = self.file(from)?;
        if from.is_empty() || !src.exists() {
            return Err("Nicht gefunden".into());
        }
        let dir = self.abs(folder)?;
        fs::create_dir_all(&dir).map_err(err)?;
        if src.is_dir() && dir.starts_with(&src) {
            return Err("Ein Ordner kann nicht in sich selbst verschoben werden.".into());
        }
        let is_dir = src.is_dir();
        let clean = sanitize(name);
        let file = if is_dir { clean } else { format!("{clean}.md") };
        let wanted = dir.join(&file);
        let logical = self.abs(from)?;
        let sealed = src != logical;
        if wanted == logical {
            return Ok(from.to_string());
        }
        // Nur Groß-/Kleinschreibung geändert: auf macOS/Windows "existiert" das Ziel bereits.
        let case_only = wanted.parent() == logical.parent()
            && wanted.file_name().map(|n| n.to_string_lossy().to_lowercase())
                == logical.file_name().map(|n| n.to_string_lossy().to_lowercase());
        let target = if case_only { wanted } else { Self::unique(&dir, &file) };
        fs::rename(&src, if sealed { with_suffix(&target) } else { target.clone() }).map_err(err)?;
        let to = self.rel(&target).ok_or("Ungültiger Pfad")?;
        self.move_history(from, &to);
        Ok(to)
    }

    /// Nach dem Verschieben oder Umbenennen einer Notiz ziehen ihre Anhänge mit. Nutzt eine andere
    /// Notiz sie auch, werden sie kopiert, sonst verschoben. Liefert alten und neuen Ordner.
    pub fn move_attachments(&self, from: &str, to: &str) -> Result<Option<(String, String)>> {
        let folder_of = |rel: &str| -> Result<(PathBuf, String)> {
            let path = self.abs(rel)?;
            let stem = path.file_stem().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned();
            Ok((path.parent().ok_or("Ungültiger Pfad")?.join("attachments"), sanitize(&stem)))
        };
        let (old_parent, old_name) = folder_of(from)?;
        let (new_parent, new_name) = folder_of(to)?;
        let old = old_parent.join(&old_name);
        if !old.is_dir() || old == new_parent.join(&new_name) {
            return Ok(None);
        }
        let marker = format!("attachments/{}/", old_name.to_lowercase());
        let shared = crate::search::Index::default()
            .scan(self)
            .notes
            .iter()
            .any(|n| n.path != to && crate::search::percent_decode(&n.text).to_lowercase().contains(&marker));
        fs::create_dir_all(&new_parent).map_err(err)?;
        // Nur die Schreibweise geändert: auf macOS und Windows ist das derselbe Ordner.
        let case_only = old_parent == new_parent && old_name.to_lowercase() == new_name.to_lowercase();
        let new = if case_only { new_parent.join(&new_name) } else { Self::unique(&new_parent, &new_name) };
        if shared {
            fs::create_dir_all(&new).map_err(err)?;
            for entry in fs::read_dir(&old).map_err(err)?.flatten() {
                if entry.path().is_file() {
                    fs::copy(entry.path(), new.join(entry.file_name())).map_err(err)?;
                }
            }
        } else {
            fs::rename(&old, &new).map_err(err)?;
            let _ = fs::remove_dir(&old_parent); // nur, wenn er jetzt leer ist
        }
        Ok(Some((self.rel(&old).ok_or("Ungültiger Pfad")?, self.rel(&new).ok_or("Ungültiger Pfad")?)))
    }

    pub fn duplicate(&self, rel: &str) -> Result<String> {
        let src = self.abs(rel)?;
        let bytes = self.read_file(rel)?;
        let stem = src.file_stem().ok_or("Ungültiger Pfad")?.to_string_lossy();
        let dir = src.parent().ok_or("Ungültiger Pfad")?;
        let target = Self::unique(dir, &format!("{stem} (Kopie).md"));
        let target = self.rel(&target).ok_or("Ungültiger Pfad")?;
        self.store(&target, &bytes)?;
        Ok(target)
    }

    // ---- Papierkorb ----

    fn trash_dir(&self) -> PathBuf {
        self.root.join(META).join("trash")
    }

    pub fn trash(&self, rel: &str) -> Result<()> {
        let src = self.file(rel)?;
        let sealed = src != self.abs(rel)?;
        if rel.is_empty() || !src.exists() {
            return Err("Nicht gefunden".into());
        }
        // Vor dem Verschieben bestimmen; lässt sich das nicht sicher sagen, bleiben die Anhänge liegen.
        let files = if src.is_file() && crate::search::is_markdown(rel) {
            crate::attachments::belonging_to(self, rel).unwrap_or_default()
        } else {
            Vec::new()
        };
        let (dir, entry) = self.trash_new(rel, files)?;
        let item = dir.join("item");
        fs::rename(&src, if sealed { with_suffix(&item) } else { item }).map_err(err)?;
        self.stash(&dir, &entry.files);
        Ok(())
    }

    fn trash_new(&self, original: &str, files: Vec<String>) -> Result<(PathBuf, TrashItem)> {
        let deleted = now_ms();
        let mut id = deleted.to_string();
        let mut n = 1;
        while self.trash_dir().join(&id).exists() {
            id = format!("{deleted}-{n}");
            n += 1;
        }
        let dir = self.trash_dir().join(&id);
        fs::create_dir_all(&dir).map_err(err)?;
        let entry = TrashItem { id, original: original.to_string(), deleted, files };
        Self::write_atomic(&dir.join("meta.json"), &serde_json::to_vec(&entry).map_err(err)?)?;
        Ok((dir, entry))
    }

    /// Verschiebt Anhänge in den Eintrag. Was nicht geht, bleibt einfach an seinem Platz.
    fn stash(&self, dir: &Path, files: &[String]) {
        for (i, rel) in files.iter().enumerate() {
            let (Ok(src), Ok(logical)) = (self.file(rel), self.abs(rel)) else { continue };
            let Some(name) = logical.file_name() else { continue };
            let slot = dir.join("attachments").join(i.to_string());
            if !src.is_file() || fs::create_dir_all(&slot).is_err() {
                continue;
            }
            let target = slot.join(name);
            let target = if src != logical { with_suffix(&target) } else { target };
            if fs::rename(&src, target).is_ok() {
                // Leer gewordene Ordner "attachments/<Notiz>" aufräumen.
                let mut parent = src.parent();
                for _ in 0..2 {
                    let Some(p) = parent else { break };
                    let _ = fs::remove_file(p.join(".DS_Store"));
                    if fs::remove_dir(p).is_err() {
                        break;
                    }
                    parent = p.parent();
                }
            }
        }
    }

    /// Legt nicht mehr verwendete Anhänge gemeinsam in einen Papierkorb-Eintrag.
    pub fn trash_files(&self, files: Vec<String>) -> Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        let (dir, entry) = self.trash_new("", files)?;
        self.stash(&dir, &entry.files);
        Ok(())
    }

    pub fn trash_list(&self) -> Vec<TrashItem> {
        let mut out: Vec<TrashItem> = fs::read_dir(self.trash_dir())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let item: TrashItem = serde_json::from_slice(&fs::read(e.path().join("meta.json")).ok()?).ok()?;
                let there = e.path().join("item").exists() || with_suffix(&e.path().join("item")).exists();
                (there || e.path().join("attachments").is_dir()).then_some(item)
            })
            .collect();
        out.sort_by(|a, b| b.deleted.cmp(&a.deleted));
        out
    }

    fn trash_entry(&self, id: &str) -> Result<(PathBuf, TrashItem)> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit() || c == '-') {
            return Err("Ungültiger Eintrag".into());
        }
        let dir = self.trash_dir().join(id);
        let item = serde_json::from_slice(&fs::read(dir.join("meta.json")).map_err(err)?).map_err(err)?;
        Ok((dir, item))
    }

    /// Liefert den Pfad der wiederhergestellten Notiz; leer, wenn es nur Anhänge waren.
    pub fn restore(&self, id: &str) -> Result<String> {
        let (dir, item) = self.trash_entry(id)?;
        // Erst die Anhänge: scheitert etwas, bleibt der Eintrag im Papierkorb.
        for (i, rel) in item.files.iter().enumerate() {
            let target = self.abs(rel)?;
            let parent = target.parent().ok_or("Ungültiger Pfad")?;
            let name = target.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy();
            let stored = dir.join("attachments").join(i.to_string()).join(name.as_ref());
            let sealed = !stored.is_file();
            let stored = if sealed { with_suffix(&stored) } else { stored };
            if !stored.is_file() {
                continue;
            }
            fs::create_dir_all(parent).map_err(err)?;
            let free = Self::unique(parent, &name);
            fs::rename(stored, if sealed { with_suffix(&free) } else { free }).map_err(err)?;
        }
        let source = dir.join("item");
        let sealed = !source.exists();
        let source = if sealed { with_suffix(&source) } else { source };
        if item.original.is_empty() || !source.exists() {
            let _ = fs::remove_dir_all(dir);
            return Ok(String::new());
        }
        let target = self.abs(&item.original)?;
        let parent = target.parent().ok_or("Ungültiger Pfad")?;
        fs::create_dir_all(parent).map_err(err)?;
        let name = target.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy();
        let free = Self::unique(parent, &name);
        fs::rename(source, if sealed { with_suffix(&free) } else { free.clone() }).map_err(err)?;
        let _ = fs::remove_dir_all(dir);
        self.rel(&free).ok_or_else(|| "Ungültiger Pfad".into())
    }

    pub fn delete_forever(&self, id: &str) -> Result<()> {
        let (dir, _) = self.trash_entry(id)?;
        fs::remove_dir_all(dir).map_err(err)
    }

    /// Löscht endgültig, was länger als `days` Tage im Papierkorb liegt. 0 = nie.
    pub fn purge_trash(&self, days: u32) -> Result<usize> {
        if days == 0 {
            return Ok(0);
        }
        let limit = now_ms().saturating_sub(u128::from(days) * 24 * 60 * 60 * 1000);
        let mut removed = 0;
        for item in self.trash_list().into_iter().filter(|i| i.deleted < limit) {
            self.delete_forever(&item.id)?;
            removed += 1;
        }
        Ok(removed)
    }

    // ---- Sicherung ----

    /// Packt den Notizordner (ohne Papierkorb und alte Fassungen) als ZIP nach `dir`.
    /// Von den so entstandenen Sicherungen bleiben die neuesten erhalten.
    pub fn backup(&self, dir: &Path, stamp: &str, keep: usize) -> Result<PathBuf> {
        if !stamp.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '_') {
            return Err("Ungültiger Name".into());
        }
        fs::create_dir_all(dir).map_err(err)?;
        let dir = dir.canonicalize().map_err(err)?;
        if dir.starts_with(&self.root) {
            return Err("Die Sicherung darf nicht im Notizordner selbst liegen.".into());
        }
        let tmp = tempfile::Builder::new().prefix(".tmp-").tempfile_in(&dir).map_err(err)?;
        let mut zip = zip::ZipWriter::new(tmp);
        let options = zip::write::SimpleFileOptions::default();
        let mut pending = vec![self.root.clone()];
        while let Some(folder) = pending.pop() {
            for entry in fs::read_dir(&folder).map_err(err)? {
                let entry = entry.map_err(err)?;
                // Verknüpfungen werden nicht verfolgt.
                let kind = entry.file_type().map_err(err)?;
                let path = entry.path();
                let name = self.rel(&path).ok_or("Ungültiger Pfad")?;
                let skipped = name == format!("{META}/history")
                    || name == format!("{META}/trash")
                    || entry.file_name().to_string_lossy().starts_with(".tmp-");
                if skipped {
                    continue;
                }
                if kind.is_dir() {
                    pending.push(path);
                } else if kind.is_file() {
                    let meta = entry.metadata().map_err(err)?;
                    let modified = meta.modified().map_err(err)?;
                    // ZIP64 nur, wo nötig: Windows kann Archive, die es überall benutzen, nicht öffnen.
                    let options = options.large_file(meta.len() >= 4_000_000_000);
                    zip.start_file(name, zip_time(modified).map_or(options, |t| options.last_modified_time(t))).map_err(err)?;
                    std::io::copy(&mut fs::File::open(&path).map_err(err)?, &mut zip).map_err(err)?;
                }
            }
        }
        let tmp = zip.finish().map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        let target = Self::unique(&dir, &format!("{BACKUP_PREFIX}{stamp}.zip"));
        tmp.persist(&target).map_err(err)?;

        // Aufgeräumt werden nur Dateien, die genau nach unseren Sicherungen aussehen.
        let mut old: Vec<PathBuf> = fs::read_dir(&dir)
            .map_err(err)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                    n.strip_prefix(BACKUP_PREFIX)
                        .and_then(|n| n.strip_suffix(".zip"))
                        .is_some_and(|n| n.chars().all(|c| c.is_ascii_digit() || "-_ ".contains(c)))
                })
            })
            .collect();
        old.sort();
        while old.len() > keep.max(1) {
            let _ = fs::remove_file(old.remove(0));
        }
        Ok(target)
    }

    /// Bringt den Notizordner auf den Stand einer Sicherung. Gelöscht wird nichts: Der bisherige
    /// Inhalt kommt in einen neuen Ordner daneben, dessen Pfad geliefert wird.
    pub fn restore_backup(&self, archive: &Path, stamp: &str) -> Result<PathBuf> {
        if !stamp.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '_') {
            return Err("Ungültiger Name".into());
        }
        let parent = self.root.parent().ok_or("Ungültiger Pfad")?;
        let mut zip = zip::ZipArchive::new(fs::File::open(archive).map_err(err)?).map_err(err)?;
        // Erst vollständig auspacken; schlägt das fehl, bleibt alles, wie es ist.
        let unpacked = tempfile::Builder::new().prefix(".tmp-restore-").tempdir_in(parent).map_err(err)?;
        let mut notes = 0;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(err)?;
            let name = entry.enclosed_name().ok_or("Die Datei ist keine Sicherung dieser App.")?;
            if entry.is_dir() {
                continue;
            }
            let text = name.to_string_lossy();
            if crate::search::is_markdown(text.strip_suffix(SUFFIX).unwrap_or(&text)) {
                notes += 1;
            }
            let target = unpacked.path().join(&name);
            fs::create_dir_all(target.parent().ok_or("Ungültiger Pfad")?).map_err(err)?;
            let mut file = fs::File::create(&target).map_err(err)?;
            std::io::copy(&mut entry, &mut file).map_err(err)?;
            if let Some(time) = entry.last_modified().and_then(system_time) {
                let _ = file.set_modified(time);
            }
        }
        if notes == 0 {
            return Err("Die Datei ist keine Sicherung dieser App.".into());
        }

        let name = file_name(&self.root)?;
        let aside = Self::unique(parent, &format!("{name} vor Wiederherstellung {stamp}"));
        fs::create_dir(&aside).map_err(err)?;
        // Verlauf und Papierkorb stecken nicht in der Sicherung. Sie bleiben, solange der
        // Schlüssel derselbe ist; sonst wären sie danach nicht mehr lesbar.
        let same_key = fs::read(self.root.join(KEY_FILE)).ok() == fs::read(unpacked.path().join(KEY_FILE)).ok();
        for entry in fs::read_dir(&self.root).map_err(err)?.flatten() {
            let name = entry.file_name();
            if name == META {
                fs::create_dir_all(aside.join(META)).map_err(err)?;
                for inner in fs::read_dir(entry.path()).map_err(err)?.flatten() {
                    let inner_name = inner.file_name();
                    if !same_key || (inner_name != "history" && inner_name != "trash") {
                        fs::rename(inner.path(), aside.join(META).join(inner_name)).map_err(err)?;
                    }
                }
            } else if !name.to_string_lossy().starts_with('.') {
                fs::rename(entry.path(), aside.join(name)).map_err(err)?;
            }
        }
        for entry in fs::read_dir(unpacked.path()).map_err(err)?.flatten() {
            let target = self.root.join(entry.file_name());
            if entry.file_name() == META {
                fs::create_dir_all(&target).map_err(err)?;
                for inner in fs::read_dir(entry.path()).map_err(err)?.flatten() {
                    fs::rename(inner.path(), target.join(inner.file_name())).map_err(err)?;
                }
            } else if !target.exists() {
                fs::rename(entry.path(), target).map_err(err)?;
            }
        }
        Ok(aside)
    }

    /// Schreibt eine ZIP-Datei zum Weitergeben: Notiztexte liefert die Oberfläche (Links ggf.
    /// angepasst), Anhänge kommen direkt aus dem Ordner – beides immer unverschlüsselt.
    pub fn export_zip(&self, target: &Path, texts: &[(String, String)], files: &[(String, String)]) -> Result<()> {
        let dir = target.parent().ok_or("Ungültiger Pfad")?;
        let tmp = tempfile::Builder::new().prefix(".tmp-").tempfile_in(dir).map_err(err)?;
        let mut zip = zip::ZipWriter::new(tmp);
        let options = zip::write::SimpleFileOptions::default();
        for (name, content) in texts {
            zip.start_file(name.as_str(), options).map_err(err)?;
            zip.write_all(content.as_bytes()).map_err(err)?;
        }
        for (name, source) in files {
            let (plain, file) = (self.abs(source)?, self.file(source)?);
            zip.start_file(name.as_str(), options.large_file(fs::metadata(&file).map_err(err)?.len() >= 4_000_000_000)).map_err(err)?;
            if plain == file {
                std::io::copy(&mut fs::File::open(&file).map_err(err)?, &mut zip).map_err(err)?;
            } else {
                zip.write_all(&self.read_file(source)?).map_err(err)?;
            }
        }
        zip.finish().map_err(err)?.persist(target).map_err(err)?;
        Ok(())
    }

    /// Packt eine ZIP-Datei mit Notizen in einen neuen Ordner unter `parent`. Liefert den Ordner
    /// und die Notizen darin. Bestehendes wird nie überschrieben.
    pub fn import_zip(&self, archive: &Path, parent: &str) -> Result<(String, Vec<String>)> {
        let mut zip = zip::ZipArchive::new(fs::File::open(archive).map_err(err)?).map_err(err)?;
        let mut entries = Vec::new();
        for i in 0..zip.len() {
            let entry = zip.by_index(i).map_err(err)?;
            let path = entry.enclosed_name().ok_or("Die ZIP-Datei enthält ungültige Pfade.")?;
            let parts: Vec<String> = path.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
            // Verstecktes (auch .notizen) und Beiwerk von macOS bleiben draußen.
            if entry.is_dir() || parts.iter().any(|p| p.starts_with('.') || p == "__MACOSX") || parts.is_empty() {
                continue;
            }
            if parts.last().is_some_and(|n| n.ends_with(SUFFIX)) {
                return Err("Diese Datei ist verschlüsselt. Verwende dafür „Wiederherstellen“.".into());
            }
            entries.push((i, parts));
        }
        if !entries.iter().any(|(_, p)| crate::search::is_markdown(p.last().unwrap())) {
            return Err("Die ZIP-Datei enthält keine Notizen (.md).".into());
        }
        // Steckt alles in einem Ordner, heißt der neue Ordner wie dieser, sonst wie die Datei.
        let top = &entries[0].1[0];
        let wrapped = top != "attachments" && entries.iter().all(|(_, p)| p.len() > 1 && &p[0] == top);
        let name = if wrapped { top.clone() } else { archive.file_stem().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned() };
        let folder = Self::unique(&self.abs(parent)?, &sanitize(&name));
        fs::create_dir_all(&folder).map_err(err)?;
        let folder = self.rel(&folder).ok_or("Ungültiger Pfad")?;
        let mut notes = Vec::new();
        for (i, parts) in entries {
            let rel = format!("{folder}/{}", parts[usize::from(wrapped)..].join("/"));
            let mut entry = zip.by_index(i).map_err(err)?;
            let target = self.abs(&rel)?;
            fs::create_dir_all(target.parent().ok_or("Ungültiger Pfad")?).map_err(err)?;
            if self.keys.is_none() {
                std::io::copy(&mut entry, &mut fs::File::create(&target).map_err(err)?).map_err(err)?;
            } else {
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut entry, &mut bytes).map_err(err)?;
                self.store(&rel, &bytes)?;
            }
            if crate::search::is_markdown(&rel) {
                notes.push(rel);
            }
        }
        notes.sort();
        Ok((folder, notes))
    }

    // ---- Anhänge ----

    /// Speichert einen Anhang neben der Notiz und liefert den relativen Link (unkodiert).
    pub fn attach(&self, note: &str, name: &str, bytes: &[u8]) -> Result<String> {
        let note_path = self.abs(note)?;
        let stem = note_path.file_stem().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned();
        let parent = note_path.parent().ok_or("Ungültiger Pfad")?;
        let dir = parent.join("attachments").join(sanitize(&stem));
        let parent_rel = self.rel(&dir).ok_or("Ungültiger Pfad")?;
        self.abs(&parent_rel)?;
        fs::create_dir_all(&dir).map_err(err)?;
        let clean = sanitize(name);
        // Gleicher Name und Inhalt: vorhandene Datei wiederverwenden.
        let same = dir.join(&clean);
        let same_rel = self.rel(&same).ok_or("Ungültiger Pfad")?;
        let reuse = self.read_file(&same_rel).map(|b| b == bytes).unwrap_or(false);
        let target = if reuse { same } else { Self::unique(&dir, &clean) };
        if !reuse {
            self.store(&self.rel(&target).ok_or("Ungültiger Pfad")?, bytes)?;
        }
        let file = target.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned();
        Ok(format!("attachments/{}/{}", sanitize(&stem), file))
    }
}

/// ZIP kennt nur Datum und Uhrzeit ab 1980; gespeichert wird in UTC.
fn zip_time(time: std::time::SystemTime) -> Option<zip::DateTime> {
    let secs = time.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    let (days, day_secs) = ((secs / 86_400) as i64, secs % 86_400);
    // Kalenderrechnung nach Howard Hinnant ("civil_from_days").
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u8;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u8;
    let year = (yoe + era * 400 + i64::from(month <= 2)) as u16;
    zip::DateTime::from_date_and_time(year, month, day, (day_secs / 3600) as u8, (day_secs / 60 % 60) as u8, (day_secs % 60) as u8).ok()
}

fn system_time(t: zip::DateTime) -> Option<std::time::SystemTime> {
    // Sicherungen älterer Versionen tragen nur den 1.1.1980.
    if t.year() <= 1980 {
        return None;
    }
    let month = i64::from(t.month());
    let year = i64::from(t.year()) - i64::from(month <= 2);
    let era = year / 400;
    let yoe = year - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + i64::from(t.day()) - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    let secs = days * 86_400 + i64::from(t.hour()) * 3600 + i64::from(t.minute()) * 60 + i64::from(t.second());
    Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs.try_into().ok()?))
}

pub fn with_suffix(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(SUFFIX);
    PathBuf::from(name)
}

fn file_name(path: &Path) -> Result<String> {
    Ok(path.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned())
}

/// Was in einem verschlüsselten Ordner verschlüsselt wird: Notizen, Anhänge, Verlauf, Papierkorb
/// und App-Daten. Andere Dateien, die zufällig im Ordner liegen, fasst die App nicht an.
pub fn encrypts(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    let note = crate::search::is_markdown(rel) || parts[..parts.len() - 1].contains(&"attachments");
    match parts.as_slice() {
        [META, "state.json"] | [META, "history", ..] | [META, "trash", _, "item"] => true,
        [META, "trash", _, "attachments", ..] => true,
        [META, "trash", _, "item", ..] => note,
        [META, ..] => false,
        _ => note,
    }
}

/// Eine Datei unterhalb des Ordners von `source`. Nur harmlose Medien und Dokumente, damit eine
/// fremde Webseite beim Import keine beliebigen Dateien einsammeln kann.
pub fn sibling(source: &Path, relative: &str) -> Result<PathBuf> {
    const ALLOWED: &[&str] = &[
        "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "pdf", "doc", "docx", "xls", "xlsx", "ppt",
        "pptx", "zip", "csv", "txt", "mp3", "mp4",
    ];
    let dir = source.parent().ok_or("Ungültiger Pfad")?.canonicalize().map_err(err)?;
    let file = dir.join(relative).canonicalize().map_err(err)?;
    let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !file.starts_with(&dir) || !ALLOWED.contains(&ext.as_str()) {
        return Err("Datei wird nicht übernommen".into());
    }
    Ok(file)
}

/// Dateitypen, die beim Öffnen Code ausführen könnten.
pub fn is_unsafe_to_open(path: &Path) -> bool {
    const BLOCKED: &[&str] = &[
        "exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "js", "jse", "wsf", "hta", "lnk",
        "reg", "jar", "app", "command", "sh", "zsh", "bash", "tool", "pkg", "dmg", "terminal",
        "workflow", "scpt", "desktop", "appimage", "py", "rb", "pl", "url", "webloc", "inetloc",
        "fileloc", "cpl", "msc", "pif", "iso", "img", "html", "htm", "xhtml", "mht", "mhtml", "svg",
    ];
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    };
    #[cfg(not(unix))]
    let executable = false;
    path.is_dir() || executable || BLOCKED.contains(&ext.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault() -> (tempfile::TempDir, Vault) {
        let d = tempfile::tempdir().unwrap();
        let v = Vault::open(d.path().to_path_buf()).unwrap();
        (d, v)
    }

    fn saved_hash(r: SaveResult) -> String {
        match r {
            SaveResult::Saved { hash } => hash,
            other => panic!("erwartet Saved, erhalten {other:?}"),
        }
    }

    #[test]
    fn unicode_spaces_and_long_names() {
        let (_d, v) = vault();
        let p = v.create("Büro Ünterlagen", "Übersicht 日本 🎉 – Ärger", "ä\r\n").unwrap();
        assert_eq!(v.read(&p).unwrap().content, "ä\r\n");
        let long = "ü".repeat(400);
        let p2 = v.create("", &long, "x").unwrap();
        assert!(p2.len() <= 204 && v.read(&p2).is_ok());
        assert_eq!(sanitize("a/b:c*?"), "a-b-c--");
        assert_eq!(sanitize("CON"), "_CON");
        assert_eq!(sanitize("..."), "Unbenannt");
    }

    #[test]
    fn rejects_escaping_paths() {
        let (_d, v) = vault();
        assert!(v.abs("../x").is_err());
        assert!(v.abs("a/../../x").is_err());
        assert!(v.abs("/etc/passwd").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape() {
        let (_d, v) = vault();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), v.root.join("link")).unwrap();
        assert!(v.save("link/x.md", "x", None).is_err());
    }

    #[test]
    fn external_change_is_never_overwritten() {
        let (_d, v) = vault();
        let p = v.create("", "Notiz", "eins").unwrap();
        let base = v.read(&p).unwrap().hash;
        fs::write(v.root.join(&p), "extern").unwrap();
        match v.save(&p, "meins", Some(&base)).unwrap() {
            SaveResult::Conflict { content, .. } => assert_eq!(content.as_deref(), Some("extern")),
            other => panic!("{other:?}"),
        }
        assert_eq!(fs::read_to_string(v.root.join(&p)).unwrap(), "extern");
    }

    #[test]
    fn external_delete_is_a_conflict() {
        let (_d, v) = vault();
        let p = v.create("", "Notiz", "eins").unwrap();
        let base = v.read(&p).unwrap().hash;
        fs::remove_file(v.root.join(&p)).unwrap();
        assert!(matches!(
            v.save(&p, "meins", Some(&base)).unwrap(),
            SaveResult::Conflict { content: None, .. }
        ));
        assert!(!v.root.join(&p).exists());
    }

    #[test]
    fn saving_keeps_history_and_leaves_no_temp_files() {
        let (_d, v) = vault();
        let p = v.create("", "Notiz", "eins").unwrap();
        let h = v.read(&p).unwrap().hash;
        let h2 = saved_hash(v.save(&p, "zwei", Some(&h)).unwrap());
        saved_hash(v.save(&p, "drei", Some(&h2)).unwrap());
        let versions = v.history(&p).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(v.history_read(&p, &versions[0].id).unwrap(), "eins");
        assert!(!fs::read_dir(&v.root)
            .unwrap()
            .any(|e| e.unwrap().file_name().to_string_lossy().starts_with(".tmp-")));
    }

    #[test]
    fn trash_and_restore_without_overwriting() {
        let (_d, v) = vault();
        let p = v.create("A", "Notiz", "alt").unwrap();
        v.trash(&p).unwrap();
        assert!(!v.root.join(&p).exists());
        v.create("A", "Notiz", "neu").unwrap();
        let id = v.trash_list()[0].id.clone();
        let restored = v.restore(&id).unwrap();
        assert_eq!(restored, "A/Notiz 2.md");
        assert_eq!(v.read(&restored).unwrap().content, "alt");
        assert_eq!(v.read(&p).unwrap().content, "neu");
        assert!(v.restore("../x").is_err());
    }

    #[test]
    fn rename_and_move_never_clobber() {
        let (_d, v) = vault();
        let a = v.create("", "A", "a").unwrap();
        v.create("", "B", "b").unwrap();
        assert_eq!(v.relocate(&a, "", "B").unwrap(), "B 2.md");
        assert_eq!(v.read("B.md").unwrap().content, "b");
        assert_eq!(v.relocate("B.md", "", "b").unwrap(), "b.md");
    }

    #[test]
    fn import_reads_only_media_next_to_the_source() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("seite");
        fs::create_dir_all(dir.join("seite_files")).unwrap();
        fs::write(dir.join("seite.html"), "x").unwrap();
        fs::write(dir.join("seite_files/a b.png"), "x").unwrap();
        fs::write(dir.join("geheim.key"), "x").unwrap();
        fs::write(d.path().join("fremd.png"), "x").unwrap();
        let source = dir.join("seite.html");
        assert!(sibling(&source, "seite_files/a b.png").is_ok());
        assert!(sibling(&source, "../fremd.png").is_err());
        assert!(sibling(&source, "geheim.key").is_err());
        assert!(sibling(&source, d.path().join("fremd.png").to_str().unwrap()).is_err());
    }

    #[test]
    fn purge_removes_only_old_trash() {
        let (_d, v) = vault();
        let p = v.create("", "Alt", "x").unwrap();
        v.trash(&p).unwrap();
        assert_eq!(v.purge_trash(0).unwrap(), 0);
        assert_eq!(v.purge_trash(30).unwrap(), 0);
        let mut item = v.trash_list().remove(0);
        item.deleted -= 31 * 24 * 60 * 60 * 1000;
        let meta = v.root.join(META).join("trash").join(&item.id).join("meta.json");
        fs::write(meta, serde_json::to_vec(&item).unwrap()).unwrap();
        assert_eq!(v.purge_trash(30).unwrap(), 1);
        assert!(v.trash_list().is_empty());
    }

    #[test]
    fn backup_is_a_zip_outside_the_vault_and_keeps_the_newest() {
        let (_d, v) = vault();
        let gone = v.create("", "Weg", "x").unwrap();
        v.trash(&gone).unwrap();
        v.create("Arbeit", "Plan", "Inhalt").unwrap();
        assert!(v.backup(&v.root.join("x"), "2027-01-01_0000", 3).is_err());
        let out = tempfile::tempdir().unwrap();
        fs::write(out.path().join("fremd.zip"), "x").unwrap();
        fs::write(out.path().join("Notizen-Sicherung-wichtig.zip"), "x").unwrap();
        let mut last = PathBuf::new();
        for i in 0..12 {
            last = v.backup(out.path(), &format!("2027-01-01_{i:04}"), 3).unwrap();
        }
        // Kleine Dateien ohne ZIP64-Platzhalter (Größe im Dateikopf), sonst streikt Windows.
        assert_ne!(fs::read(&last).unwrap()[18..26], [0xff; 8]);
        let mut zip = zip::ZipArchive::new(fs::File::open(&last).unwrap()).unwrap();
        let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect();
        assert_eq!(names, vec!["Arbeit/Plan.md".to_string()]);
        assert_eq!(fs::read_dir(out.path()).unwrap().count(), 3 + 2);
    }

    #[test]
    fn restoring_a_backup_keeps_the_previous_state_aside() {
        let base = tempfile::tempdir().unwrap();
        let v = Vault::open(base.path().join("Notizen")).unwrap();
        let note = v.create("Arbeit", "Plan", "alt").unwrap();
        let then = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(v.root.join(&note)).unwrap().set_modified(then).unwrap();
        let out = tempfile::tempdir().unwrap();
        let zip = v.backup(out.path(), "2027-01-01_0000", 3).unwrap();
        fs::write(v.root.join(&note), "neu").unwrap();
        v.create("", "Dazu", "x").unwrap();
        let gone = v.create("", "Weg", "y").unwrap();
        v.trash(&gone).unwrap();

        let aside = v.restore_backup(&zip, "2027-01-02_0000").unwrap();
        assert_eq!(fs::read_to_string(v.root.join(&note)).unwrap(), "alt");
        assert_eq!(fs::metadata(v.root.join(&note)).unwrap().modified().unwrap(), then);
        assert!(!v.root.join("Dazu.md").exists());
        assert!(v.root.join(".notizen/trash").is_dir());
        assert_eq!(fs::read_to_string(aside.join(&note)).unwrap(), "neu");
        assert!(aside.join("Dazu.md").exists());

        // Eine fremde ZIP-Datei ändert nichts.
        let other = out.path().join("fremd.zip");
        let mut writer = zip::ZipWriter::new(fs::File::create(&other).unwrap());
        writer.start_file("x.txt", zip::write::SimpleFileOptions::default()).unwrap();
        writer.finish().unwrap();
        assert!(v.restore_backup(&other, "2027-01-03_0000").is_err());
        assert!(v.root.join(&note).exists());
    }

    fn contains(dir: &Path, needle: &str) -> bool {
        fs::read_dir(dir).unwrap().flatten().any(|e| {
            let p = e.path();
            if p.is_dir() {
                contains(&p, needle)
            } else {
                fs::read(&p).unwrap().windows(needle.len()).any(|w| w == needle.as_bytes())
            }
        })
    }

    #[test]
    fn trashed_attachments_stay_sealed_and_come_back() {
        let (_d, mut v) = vault();
        let note = v.create("Arbeit", "Plan", "![](attachments/Plan/Bild.png)\n").unwrap();
        v.attach(&note, "Bild.png", b"GEHEIM bild").unwrap();
        v.trash(&note).unwrap();

        // Erst nach dem Löschen verschlüsselt: auch der Eintrag im Papierkorb muss dabei sein.
        v.keys = Some(crate::crypto::create(&v.root, "richtiges Passwort").unwrap());
        v.encrypt_all().unwrap();
        assert!(!contains(&v.root, "GEHEIM"));
        let id = v.trash_list()[0].id.clone();
        assert_eq!(v.restore(&id).unwrap(), note);
        assert_eq!(v.read_file("Arbeit/attachments/Plan/Bild.png").unwrap(), b"GEHEIM bild");

        v.trash(&note).unwrap();
        assert!(!v.root.join("Arbeit/attachments/Plan/Bild.png.age").exists());
        assert!(!contains(&v.root, "GEHEIM"));
        v.decrypt_all().unwrap();
        v.keys = None;
        let id = v.trash_list()[0].id.clone();
        v.restore(&id).unwrap();
        assert_eq!(fs::read(v.root.join("Arbeit/attachments/Plan/Bild.png")).unwrap(), b"GEHEIM bild");
    }

    #[test]
    fn encryption_leaves_no_plain_text_and_is_reversible() {
        let (_d, mut v) = vault();
        let note = v.create("Arbeit", "Plan", "GEHEIM eins").unwrap();
        let h = v.read(&note).unwrap().hash;
        v.save(&note, "GEHEIM zwei", Some(&h)).unwrap();
        v.attach(&note, "Bild.png", b"GEHEIM bild").unwrap();
        let gone = v.create("", "Weg", "GEHEIM drei").unwrap();
        v.trash(&gone).unwrap();
        v.store(&format!("{META}/state.json"), b"{\"GEHEIM\":1}").unwrap();
        fs::write(v.root.join("fremd.xls"), "offen").unwrap();
        let before = fs::metadata(v.root.join(&note)).unwrap().modified().unwrap();

        v.keys = Some(crate::crypto::create(&v.root, "richtiges Passwort").unwrap());
        let (done, other) = v.encrypt_all().unwrap();
        assert_eq!((done, other), (5, 1));
        assert!(!contains(&v.root, "GEHEIM"));
        assert!(v.root.join("Arbeit/Plan.md.age").is_file() && !v.root.join(&note).exists());
        assert_eq!(fs::metadata(v.root.join("Arbeit/Plan.md.age")).unwrap().modified().unwrap(), before);
        assert_eq!(v.encrypt_all().unwrap().0, 0);

        // Weiterarbeiten im verschlüsselten Ordner.
        let n = v.read(&note).unwrap();
        assert_eq!(n.content, "GEHEIM zwei");
        saved_hash(v.save(&note, "GEHEIM vier", Some(&n.hash)).unwrap());
        assert_eq!(v.history_read(&note, &v.history(&note).unwrap()[0].id).unwrap(), "GEHEIM eins");
        assert_eq!(v.read_file("Arbeit/attachments/Plan/Bild.png").unwrap(), b"GEHEIM bild");
        assert_eq!(v.create("Arbeit", "Plan", "GEHEIM neu").unwrap(), "Arbeit/Plan 2.md");
        let moved = v.relocate(&note, "", "Umbenannt").unwrap();
        assert_eq!(moved, "Umbenannt.md");
        assert_eq!(v.history(&moved).unwrap().len(), 1);
        let copy = v.duplicate(&moved).unwrap();
        v.trash(&copy).unwrap();
        let id = v.trash_list()[0].id.clone();
        assert_eq!(v.restore(&id).unwrap(), copy);
        assert_eq!(v.read(&copy).unwrap().content, "GEHEIM vier");
        assert!(!contains(&v.root, "GEHEIM"));

        // Ein anderes Objekt ohne Schlüssel kommt nicht heran.
        let locked = Vault::open(v.root.clone()).unwrap();
        assert!(locked.locked() && locked.read(&moved).is_err());
        assert!(locked.store("x.md", b"x").is_err() && !v.root.join("x.md").exists());
        assert!(crate::crypto::unlock(&v.root, "falsches Passwort").is_err());

        crate::crypto::change_password(&v.root, "richtiges Passwort", "neues Passwort").unwrap();
        assert!(crate::crypto::unlock(&v.root, "richtiges Passwort").is_err());
        v.keys = Some(crate::crypto::unlock(&v.root, "neues Passwort").unwrap());

        v.decrypt_all().unwrap();
        assert!(!v.encrypted() && v.keys.is_none());
        assert_eq!(fs::read_to_string(v.root.join(&moved)).unwrap(), "GEHEIM vier");
        assert_eq!(fs::read(v.root.join("Arbeit/attachments/Plan/Bild.png")).unwrap(), b"GEHEIM bild");
        assert!(!v.all_files().unwrap().iter().any(|f| f.ends_with(SUFFIX)));
    }

    #[test]
    fn short_passwords_are_refused_and_keys_never_overwritten() {
        let (_d, v) = vault();
        assert!(crate::crypto::create(&v.root, "kurz").is_err());
        crate::crypto::create(&v.root, "lang genug").unwrap();
        assert!(crate::crypto::create(&v.root, "noch eines").is_err());
    }

    #[test]
    fn attachments() {
        let (_d, v) = vault();
        let note = v.create("Arbeit", "Plan Ö", "").unwrap();
        let l1 = v.attach(&note, "Bild 1.png", b"abc").unwrap();
        assert_eq!(l1, "attachments/Plan Ö/Bild 1.png");
        assert_eq!(v.attach(&note, "Bild 1.png", b"abc").unwrap(), l1);
        assert_eq!(v.attach(&note, "Bild 1.png", b"xyz").unwrap(), "attachments/Plan Ö/Bild 1 2.png");
        let evil = v.attach(&note, "../../evil.sh", b"x").unwrap();
        assert!(evil.starts_with("attachments/Plan Ö/") && !evil.contains("../"));
        assert!(is_unsafe_to_open(Path::new("x.EXE")));
    }
    #[test]
    fn attachments_travel_with_their_note() {
        let d = tempfile::tempdir().unwrap();
        let v = Vault::open(d.path().into()).unwrap();
        let note = v.create("Alt", "Plan", "").unwrap();
        let link = v.attach(&note, "bild.png", b"x").unwrap();
        std::fs::write(v.root.join(&note), format!("![]({link})\n")).unwrap();
        let to = v.relocate(&note, "Neu", "Plan").unwrap();
        let moved = v.move_attachments(&note, &to).unwrap().unwrap();
        assert_eq!(moved, ("Alt/attachments/Plan".into(), "Neu/attachments/Plan".into()));
        assert!(v.root.join("Neu/attachments/Plan/bild.png").exists());
        assert!(!v.root.join("Alt/attachments").exists());

        // Nutzt eine zweite Notiz die Dateien auch, bleiben sie dort und werden kopiert.
        std::fs::write(v.root.join("Neu/Kopie.md"), "![](attachments/Plan/bild.png)\n").unwrap();
        let back = v.relocate(&to, "Alt", "Plan").unwrap();
        assert!(v.move_attachments(&to, &back).unwrap().is_some());
        assert!(v.root.join("Neu/attachments/Plan/bild.png").exists());
        assert!(v.root.join("Alt/attachments/Plan/bild.png").exists());
    }
    #[test]
    fn notes_travel_as_zip() {
        let (_d, v) = vault();
        let note = v.create("Arbeit", "Plan", "![](attachments/Plan/a.png)\n").unwrap();
        v.attach(&note, "a.png", b"bild").unwrap();
        let out = tempfile::tempdir().unwrap();
        let zip = out.path().join("Weitergabe.zip");
        v.export_zip(
            &zip,
            &[("Arbeit/Plan.md".into(), "![](attachments/Plan/a.png)\n".into())],
            &[("Arbeit/attachments/Plan/a.png".into(), "Arbeit/attachments/Plan/a.png".into())],
        )
        .unwrap();
        // Zweimal importiert entstehen zwei Ordner, nichts wird überschrieben.
        let (first, notes) = v.import_zip(&zip, "").unwrap();
        assert_eq!((first.as_str(), notes), ("Arbeit 2", vec!["Arbeit 2/Plan.md".to_string()]));
        assert_eq!(v.read_file("Arbeit 2/attachments/Plan/a.png").unwrap(), b"bild");
        assert_eq!(v.import_zip(&zip, "").unwrap().0, "Arbeit 3");
    }
}
