//! Index im Arbeitsspeicher: Titel, Text, Tags, Links, Aufgaben und Anhänge.
//! Nur geänderte Dateien (Zeit oder Größe) werden neu gelesen.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use percent_encoding::percent_decode_str;
use serde::Serialize;

use crate::crypto::SUFFIX;
use crate::vault::{Vault, META};

const MAX_NOTE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct Task {
    pub line: usize,
    pub text: String,
    pub done: bool,
    pub due: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub path: String,
    pub title: String,
    pub modified: u64,
    pub preview: String,
    pub tags: Vec<String>,
    pub links: Vec<String>,
    pub tasks: Vec<Task>,
    #[serde(skip)]
    pub attachments: Vec<String>,
    #[serde(skip)]
    pub(crate) text: String,
    #[serde(skip)]
    lower: String,
    #[serde(skip)]
    size: u64,
}

#[derive(Debug, Serialize)]
pub struct Listing {
    pub notes: Vec<Entry>,
    pub folders: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Hit {
    pub path: String,
    pub snippet: String,
    pub score: u32,
}

#[derive(Default)]
pub struct Index {
    notes: HashMap<String, Entry>,
    files: HashMap<PathBuf, (u64, u64, String)>,
}

fn stamp(m: &fs::Metadata) -> (u64, u64) {
    let t = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    (t.map(|d| d.as_millis() as u64).unwrap_or(0), m.len())
}

/// Bei verschlüsselten Ordnern heißt "Notiz.md.age" nach außen "Notiz.md".
fn walk(dir: &Path, folders: &mut Vec<PathBuf>, notes: &mut Vec<(PathBuf, fs::Metadata)>, sealed: bool) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == META || name == "node_modules" {
            continue;
        }
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        let path = e.path();
        if kind.is_dir() {
            if name != "attachments" {
                folders.push(path.clone());
                walk(&path, folders, notes, sealed);
            }
        } else {
            let logical = match name.strip_suffix(SUFFIX) {
                Some(inner) if sealed => inner,
                _ => &name,
            };
            if !is_markdown(logical) {
                continue;
            }
            if let Ok(m) = e.metadata() {
                notes.push((dir.join(logical), m));
            }
        }
    }
}

pub fn is_markdown(name: &str) -> bool {
    let l = name.to_lowercase();
    l.ends_with(".md") || l.ends_with(".markdown")
}

impl Index {
    pub fn scan(&mut self, vault: &Vault) -> Listing {
        let mut folders = Vec::new();
        let mut files = Vec::new();
        walk(&vault.root, &mut folders, &mut files, vault.keys.is_some());
        let mut seen = HashSet::new();
        for (path, meta) in files {
            let Some(rel) = vault.rel(&path) else { continue };
            let (modified, size) = stamp(&meta);
            // Offene und verschlüsselte Fassung zugleich: nur einmal zeigen.
            if !seen.insert(rel.clone()) {
                continue;
            }
            if self.notes.get(&rel).is_some_and(|e| e.modified == modified && e.size == size) {
                continue;
            }
            let text = if size <= MAX_NOTE_BYTES {
                vault.read_file(&rel).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
            } else {
                String::new()
            };
            self.notes.insert(rel.clone(), parse(rel, text, modified, size));
        }
        self.notes.retain(|k, _| seen.contains(k));
        let mut notes: Vec<Entry> = self.notes.values().cloned().collect();
        notes.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
        let mut folders: Vec<String> = folders.iter().filter_map(|f| vault.rel(f)).collect();
        folders.sort_by_key(|f| f.to_lowercase());
        Listing { notes, folders }
    }

    fn attachment_text(&mut self, vault: &Vault, rel: &str) -> String {
        let Ok(path) = vault.file(rel) else { return String::new() };
        let Ok(meta) = fs::metadata(&path) else { return String::new() };
        let (modified, size) = stamp(&meta);
        if let Some((m, s, text)) = self.files.get(&path) {
            if *m == modified && *s == size {
                return text.clone();
            }
        }
        let ext = Path::new(rel).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let text = if size <= MAX_ATTACHMENT_BYTES {
            vault.read_file(rel).map(|b| extract(&ext, &b).to_lowercase()).unwrap_or_default()
        } else {
            String::new()
        };
        self.files.insert(path, (modified, size, text.clone()));
        text
    }

    /// Alle Wörter müssen vorkommen. `tag:x` filtert nach Tags.
    pub fn search(&mut self, vault: &Vault, query: &str) -> Vec<Hit> {
        self.search_in(vault, query, "", &[])
    }

    /// Nur unterhalb von `folder` (leer = überall) und nicht in den Ordnern aus `skip`. Gefiltert
    /// wird vor dem Begrenzen der Trefferzahl.
    pub fn search_in(&mut self, vault: &Vault, query: &str, folder: &str, skip: &[String]) -> Vec<Hit> {
        self.scan(vault);
        let terms: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
        if terms.is_empty() {
            return Vec::new();
        }
        let below = |path: &str, folder: &str| path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'));
        let keys: Vec<String> = self.notes.keys().cloned().collect();
        let mut hits = Vec::new();
        'notes: for key in keys {
            let e = self.notes[&key].clone();
            if (!folder.is_empty() && !below(&e.path, folder)) || skip.iter().any(|s| below(&e.path, s)) {
                continue;
            }
            let title = e.title.to_lowercase();
            let mut score = 0;
            let mut snippet = String::new();
            let dir = Path::new(&e.path).parent().map(Path::to_path_buf).unwrap_or_default();
            for term in &terms {
                if let Some(tag) = term.strip_prefix("tag:") {
                    if e.tags.iter().any(|t| t.to_lowercase() == tag) {
                        score += 20;
                        continue;
                    }
                    continue 'notes;
                }
                if title.contains(term.as_str()) {
                    score += 100;
                } else if e.tags.iter().any(|t| t.to_lowercase().contains(term.as_str())) {
                    score += 30;
                } else if let Some(pos) = e.lower.find(term.as_str()) {
                    score += 10;
                    if snippet.is_empty() {
                        snippet = excerpt(&e.text, &e.lower, pos);
                    }
                } else {
                    let found = e.attachments.iter().find(|a| {
                        let rel = dir.join(a);
                        a.to_lowercase().contains(term.as_str())
                            || self.attachment_text(vault, &rel.to_string_lossy()).contains(term.as_str())
                    });
                    match found {
                        Some(a) => {
                            score += 5;
                            snippet = format!("📎 {}", a.rsplit('/').next().unwrap_or(a));
                        }
                        None => continue 'notes,
                    }
                }
            }
            if snippet.is_empty() {
                snippet = e.preview.clone();
            }
            hits.push(Hit { path: e.path, snippet, score });
        }
        hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.path.cmp(&b.path)));
        hits.truncate(200);
        hits
    }
}

fn excerpt(text: &str, lower: &str, pos: usize) -> String {
    // Kleinschreibung kann die Byte-Länge ändern, deshalb über die Zeichenzahl gehen.
    let chars = lower[..pos].chars().count();
    text.chars()
        .skip(chars.saturating_sub(30))
        .take(100)
        .collect::<String>()
        .replace(['\n', '\r'], " ")
}

fn extract(ext: &str, bytes: &[u8]) -> String {
    match ext {
        "txt" | "md" | "csv" | "tsv" | "json" | "xml" | "yaml" | "yml" | "log" | "html" => String::from_utf8_lossy(bytes).into_owned(),
        // Die PDF-Bibliothek kann bei defekten Dateien abbrechen.
        "pdf" => std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes).unwrap_or_default())
            .unwrap_or_default(),
        "docx" => zip_xml(bytes, |n| n == "word/document.xml"),
        "xlsx" => zip_xml(bytes, |n| n == "xl/sharedStrings.xml"),
        "pptx" => zip_xml(bytes, |n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml")),
        "odt" | "ods" | "odp" => zip_xml(bytes, |n| n == "content.xml"),
        _ => String::new(),
    }
}

fn zip_xml(bytes: &[u8], wanted: impl Fn(&str) -> bool) -> String {
    let Ok(mut zip) = zip::ZipArchive::new(std::io::Cursor::new(bytes)) else { return String::new() };
    let names: Vec<String> = zip.file_names().filter(|n| wanted(n)).map(String::from).collect();
    let mut out = String::new();
    for name in names {
        let Ok(f) = zip.by_name(&name) else { continue };
        let mut xml = Vec::new();
        if f.take(MAX_ATTACHMENT_BYTES).read_to_end(&mut xml).is_err() {
            continue;
        }
        let mut inside = false;
        for c in String::from_utf8_lossy(&xml).chars() {
            match c {
                '<' => inside = true,
                '>' => {
                    inside = false;
                    if !out.ends_with(' ') {
                        out.push(' ');
                    }
                }
                _ if !inside => out.push(c),
                _ => {}
            }
        }
    }
    out
}

fn is_fence(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("```") || t.starts_with("~~~")
}

pub fn parse_task(line: &str) -> Option<(bool, &str)> {
    let t = line.trim_start().trim_start_matches(['>', ' ']);
    let rest = t
        .strip_prefix(['-', '*', '+'])
        .or_else(|| {
            let n = t.trim_start_matches(|c: char| c.is_ascii_digit());
            (n.len() < t.len()).then(|| n.strip_prefix(['.', ')'])).flatten()
        })?
        .strip_prefix(' ')?;
    let done = if rest.starts_with("[ ]") {
        false
    } else if rest.starts_with("[x]") || rest.starts_with("[X]") {
        true
    } else {
        return None;
    };
    Some((done, rest[3..].trim()))
}

fn due_date(text: &str) -> Option<String> {
    let start = text.find('📅').map(|i| i + '📅'.len_utf8()).or_else(|| text.find("@due(").map(|i| i + 5))?;
    let date: String = text[start..].trim_start().chars().take(10).collect();
    let ok = date.len() == 10
        && date.chars().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == '-' } else { c.is_ascii_digit() });
    ok.then_some(date)
}

/// Entfernt die Gestaltungs-Tags, damit sie weder in der Vorschau noch in Tags auftauchen.
fn unstyled(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        let name: String = tail[1..].trim_start_matches('/').chars().take_while(char::is_ascii_alphabetic).collect();
        match tail.find('>') {
            Some(end) if matches!(name.as_str(), "span" | "mark" | "sup" | "sub" | "u") => rest = &tail[end + 1..],
            _ => {
                out.push('<');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn is_tag(word: &str) -> bool {
    word.strip_prefix('#').is_some_and(|t| t.chars().any(char::is_alphabetic) && t.chars().all(|c| c.is_alphanumeric() || "-_/,".contains(c)))
}

fn parse(path: String, text: String, modified: u64, size: u64) -> Entry {
    let title = Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut tags: Vec<String> = Vec::new();
    let mut links = Vec::new();
    let mut attachments = Vec::new();
    let mut tasks = Vec::new();
    let mut preview = String::new();
    let mut fence = false;
    let mut front = false;
    let mut front_tags = false;

    let add_tag = |tags: &mut Vec<String>, t: &str| {
        let t = t.trim().trim_matches(['"', '\'', '#']);
        if !t.is_empty() && !tags.iter().any(|x| x.to_lowercase() == t.to_lowercase()) {
            tags.push(t.to_string());
        }
    };

    for (i, raw) in text.lines().enumerate() {
        let line = raw.trim_start_matches('\u{feff}');
        if i == 0 && line == "---" {
            front = true;
            continue;
        }
        if front {
            if line == "---" || line == "..." {
                front = false;
            } else if let Some(v) = line.strip_prefix("tags:") {
                front_tags = v.trim().is_empty();
                for t in v.trim().trim_matches(['[', ']']).split(',') {
                    add_tag(&mut tags, t);
                }
            } else if front_tags && line.trim_start().starts_with("- ") {
                add_tag(&mut tags, &line.trim_start()[2..]);
            } else {
                front_tags = false;
            }
            continue;
        }
        if is_fence(line) {
            fence = !fence;
            continue;
        }
        if fence {
            continue;
        }
        let styled = unstyled(line);
        let line = styled.as_str();
        if let Some((done, body)) = parse_task(line) {
            tasks.push(Task { line: i, text: body.to_string(), done, due: due_date(body) });
        }
        // Tags: #wort nach Leerraum, mit mindestens einem Buchstaben, nicht in Inline-Code.
        for (n, segment) in line.split('`').enumerate() {
            if n % 2 == 1 {
                continue;
            }
            for word in segment.split_whitespace() {
                if let Some(tag) = word.strip_prefix('#') {
                    let tag: String = tag
                        .chars()
                        .take_while(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '/'))
                        .collect();
                    if tag.chars().any(char::is_alphabetic) {
                        add_tag(&mut tags, &tag);
                    }
                }
            }
        }
        for part in line.split("[[").skip(1) {
            if let Some((inner, _)) = part.split_once("]]") {
                links.push(inner.split(['|', '#']).next().unwrap_or("").trim().to_string());
            }
        }
        collect_targets(line, &mut links, &mut attachments);
        if preview.len() < 120 {
            // Tags stehen in der Liste in einer eigenen Zeile, nicht im Anriss.
            let mut words = line.split_whitespace().collect::<Vec<_>>();
            // Nur Tags am Zeilenende: mitten im Satz würde ihr Fehlen den Satz zerreißen.
            while words.last().is_some_and(|w| is_tag(w)) {
                words.pop();
            }
            let words = words.join(" ");
            let clean = words.trim_start_matches(['#', '>', '-', '*', ' ']).trim();
            if !clean.is_empty() && !clean.starts_with('!') && !clean.starts_with('<') && !clean.starts_with('|') {
                if !preview.is_empty() {
                    preview.push(' ');
                }
                preview.push_str(&clean.replace(['*', '`', '[', ']'], ""));
            }
        }
    }
    let preview = preview.chars().take(120).collect();
    let lower = text.to_lowercase();
    Entry { path, title, modified, preview, tags, links, tasks, attachments, text, lower, size }
}

/// Liest Ziele aus `](ziel)`, `](<ziel>)` und `src="ziel"`.
fn collect_targets(line: &str, links: &mut Vec<String>, attachments: &mut Vec<String>) {
    let mut targets = Vec::new();
    for part in line.split("](").skip(1) {
        if let Some(rest) = part.strip_prefix('<') {
            if let Some((t, _)) = rest.split_once('>') {
                targets.push(t);
            }
        } else {
            let mut depth = 0;
            let end = part.find(|c| match c {
                '(' => {
                    depth += 1;
                    false
                }
                ')' if depth > 0 => {
                    depth -= 1;
                    false
                }
                ')' | ' ' => true,
                _ => false,
            });
            if let Some(end) = end {
                targets.push(&part[..end]);
            }
        }
    }
    for part in line.split("src=\"").skip(1) {
        if let Some((t, _)) = part.split_once('"') {
            targets.push(t);
        }
    }
    for t in targets {
        if t.contains("://") || t.starts_with("mailto:") || t.starts_with('#') || t.is_empty() {
            continue;
        }
        let decoded = percent_decode_str(t).decode_utf8_lossy().into_owned();
        let file = decoded.split('#').next().unwrap_or("").to_string();
        if is_markdown(&file) {
            links.push(file);
        } else {
            attachments.push(file);
        }
    }
}

/// "%20" → Leerzeichen, wie es in Markdown-Links steht.
pub(crate) fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let code = (bytes[i] == b'%').then(|| bytes.get(i + 1..i + 3)).flatten();
        match code.and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tags_links_tasks() {
        let text = "---\ntags: [Arbeit, büro]\n---\n# Titel\n#idee und `#nein` #123\n```\n#code\n```\n- [ ] Anruf 📅 2027-01-08\n- [x] fertig\nSiehe [[Plan B|den Plan]] und [x](<Unter Ordner/A.md>) ![b](attachments/n/b%20c.png)\n".to_string();
        let e = parse("n.md".into(), text, 0, 0);
        assert_eq!(e.tags, ["Arbeit", "büro", "idee"]);
        assert_eq!(e.links, ["Plan B", "Unter Ordner/A.md"]);
        assert_eq!(e.attachments, ["attachments/n/b c.png"]);
        assert_eq!(e.tasks.len(), 2);
        assert_eq!(e.tasks[0].due.as_deref(), Some("2027-01-08"));
        assert!(e.tasks[1].done);
        assert!(!parse("t.md".into(), "config #ewald #cisco\n".into(), 0, 0).preview.contains("ewald"));
        assert!(e.preview.contains("Titel"));
    }

    #[test]
    fn searches_content_and_attachments() {
        let d = tempfile::tempdir().unwrap();
        let v = Vault::open(d.path().into()).unwrap();
        let note = v.create("", "Reise", "").unwrap();
        let link = v.attach(&note, "daten.txt", "Zugnummer RJ Ötztal".as_bytes()).unwrap();
        std::fs::write(v.root.join(&note), format!("Koffer packen\n[d](<{link}>)\n")).unwrap();
        let mut idx = Index::default();
        assert_eq!(idx.search(&v, "koffer").len(), 1);
        assert_eq!(idx.search(&v, "ötztal").len(), 1);
        assert_eq!(idx.search(&v, "reise koffer").len(), 1);
        assert!(idx.search(&v, "flugzeug").is_empty());
    }

    #[test]
    fn scales_to_thousands() {
        let d = tempfile::tempdir().unwrap();
        let v = Vault::open(d.path().into()).unwrap();
        for i in 0..5000 {
            std::fs::write(v.root.join(format!("n{i}.md")), format!("# Notiz {i}\nText #tag{}\n", i % 7)).unwrap();
        }
        let mut idx = Index::default();
        assert_eq!(idx.scan(&v).notes.len(), 5000);
        let start = std::time::Instant::now();
        assert!(!idx.search(&v, "notiz 4999").is_empty());
        println!("Suche über 5000 Notizen (mit Index): {:?}", start.elapsed());
    }
}
