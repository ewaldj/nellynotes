//! Dateien, die in Notizen stecken: umbenennen, entpacken und finden, wer sie benutzt.

use crate::vault::{with_suffix, Result, Vault, META};
use unicode_normalization::UnicodeNormalization;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Nur echte Anhänge, nie Notizen oder Daten der App.
fn check(vault: &Vault, rel: &str) -> Result<PathBuf> {
    let parts: Vec<&str> = rel.split('/').collect();
    let file = vault.file(rel)?;
    if parts.iter().any(|p| p.starts_with('.')) || crate::search::is_markdown(rel) || !file.is_file() {
        return Err("Die Datei wurde nicht gefunden.".into());
    }
    Ok(file)
}

/// Gibt der Datei im selben Ordner einen neuen Namen, ohne etwas zu überschreiben.
pub fn rename(vault: &Vault, rel: &str, name: &str) -> Result<String> {
    let src = check(vault, rel)?;
    let logical = vault.abs(rel)?;
    let dir = logical.parent().ok_or("Ungültiger Pfad")?;
    let clean = crate::vault::sanitize(name);
    if crate::search::is_markdown(&clean) {
        return Err("Anhänge können nicht zu Notizen werden.".into());
    }
    let wanted = dir.join(&clean);
    if wanted == logical {
        return Ok(rel.to_string());
    }
    // Nur Groß-/Kleinschreibung geändert: auf macOS und Windows "existiert" das Ziel schon.
    let case_only = logical.file_name().map(|n| n.to_string_lossy().to_lowercase()) == Some(clean.to_lowercase());
    let target = if case_only { wanted } else { Vault::unique(dir, &clean) };
    let sealed = src != logical;
    fs::rename(&src, if sealed { with_suffix(&target) } else { target.clone() }).map_err(err)?;
    vault.rel(&target).ok_or_else(|| "Ungültiger Pfad".into())
}

/// Notizen, die auf diese Datei verweisen.
pub fn used_by(vault: &Vault, rel: &str) -> Vec<String> {
    let resolve = |note: &str, link: &str| {
        let mut parts: Vec<&str> = note.split('/').collect();
        parts.pop();
        for part in link.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                p => parts.push(p),
            }
        }
        parts.join("/").to_lowercase()
    };
    let wanted = rel.to_lowercase();
    crate::search::Index::default()
        .scan(vault)
        .notes
        .into_iter()
        .filter(|n| n.attachments.iter().any(|a| resolve(&n.path, a) == wanted))
        .map(|n| n.path)
        .collect()
}

// ---- Wer braucht welchen Anhang? ----
// Im Zweifel gilt eine Datei als verwendet: gesucht wird ihr Name überall im Text, und lässt sich
// eine Notiz nicht lesen, wird gar nichts bewegt.

fn normal(s: &str) -> String {
    s.nfc().collect::<String>().to_lowercase()
}

/// "Ordner/attachments/Plan/a.png" → "attachments/plan/a.png", so wie er in Links vorkommt.
fn key(rel: &str) -> String {
    let parts: Vec<&str> = rel.split('/').collect();
    let start = parts.iter().rposition(|p| *p == "attachments").unwrap_or(0);
    normal(&parts[start..].join("/"))
}

/// Text einer Notiz, wie geschrieben und mit aufgelösten Kodierungen.
fn readable(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes).replace('\\', "").replace("&amp;", "&");
    format!("{}\n{}", normal(&text), normal(&crate::search::percent_decode(&text)))
}

/// Alle Dateien unter `dir` als (Pfad nach außen, liegt in "attachments").
fn walk(vault: &Vault, dir: &Path, inside: bool, out: &mut Vec<(String, bool)>) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(err)? {
        let entry = entry.map_err(err)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let kind = entry.file_type().map_err(err)?;
        if name.starts_with('.') || name == META || name == "node_modules" || kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            walk(vault, &entry.path(), inside || name == "attachments", out)?;
        } else {
            let name = match name.strip_suffix(crate::crypto::SUFFIX) {
                Some(inner) if vault.keys.is_some() => inner,
                _ => &name,
            };
            out.push((vault.rel(&dir.join(name)).ok_or("Ungültiger Pfad")?, inside));
        }
    }
    Ok(())
}

fn files(vault: &Vault) -> Result<Vec<(String, bool)>> {
    let mut out = Vec::new();
    walk(vault, &vault.root, false, &mut out)?;
    out.sort();
    out.dedup();
    Ok(out)
}

/// Texte aller Notizen außer `except`, auch der gelöschten: sie sollen sich wiederherstellen lassen.
fn texts(vault: &Vault, all: &[(String, bool)], except: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for (rel, _) in all.iter().filter(|(rel, _)| rel != except && crate::search::is_markdown(rel)) {
        out.push(readable(&vault.read_file(rel)?));
    }
    for item in vault.trash_list() {
        let stored = format!("{META}/trash/{}/item", item.id);
        let path = vault.file(&stored)?;
        if path.is_file() {
            out.push(readable(&vault.read_file(&stored)?));
        } else if path.is_dir() {
            let mut inner = Vec::new();
            walk_trashed(&path, &mut inner)?;
            for file in inner {
                let rel = vault.rel(&file).ok_or("Ungültiger Pfad")?;
                let rel = rel.strip_suffix(crate::crypto::SUFFIX).unwrap_or(&rel);
                if crate::search::is_markdown(rel) {
                    out.push(readable(&vault.read_file(rel)?));
                }
            }
        }
    }
    Ok(out)
}

fn walk_trashed(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(err)? {
        let path = entry.map_err(err)?.path();
        if path.is_dir() {
            walk_trashed(&path, out)?;
        } else {
            out.push(path);
        }
    }
    Ok(())
}

/// Anhänge, die mit der Notiz gehen: ihr eigener Ordner und was sie verlinkt, ohne alles, was
/// eine andere Notiz auch verwendet.
pub fn belonging_to(vault: &Vault, rel: &str) -> Result<Vec<String>> {
    let all = files(vault)?;
    let path = Path::new(rel);
    let stem = path.file_stem().ok_or("Ungültiger Pfad")?.to_string_lossy();
    let parent = path.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let own = normal(&format!("{parent}{}attachments/{}/", if parent.is_empty() { "" } else { "/" }, crate::vault::sanitize(&stem)));
    let text = readable(&vault.read_file(rel)?);
    let mine: Vec<&String> = all
        .iter()
        .filter(|(file, inside)| *inside && (normal(file).starts_with(&own) || text.contains(&key(file))))
        .map(|(file, _)| file)
        .collect();
    if mine.is_empty() {
        return Ok(Vec::new());
    }
    let others = texts(vault, &all, rel)?;
    Ok(mine.into_iter().filter(|file| !others.iter().any(|t| t.contains(&key(file)))).cloned().collect())
}

/// Größe der Anhänge, die die Notiz erwähnt: Anzahl und Bytes.
pub fn size_of(vault: &Vault, rel: &str) -> Result<(usize, u64)> {
    let text = readable(&vault.read_file(rel)?);
    let sizes: Vec<u64> = files(vault)?
        .into_iter()
        .filter(|(file, inside)| *inside && text.contains(&key(file)))
        .filter_map(|(file, _)| fs::metadata(vault.file(&file).ok()?).ok())
        .map(|m| m.len())
        .collect();
    Ok((sizes.len(), sizes.iter().sum()))
}

/// Dateien in "attachments", die keine Notiz mehr erwähnt.
pub fn unused(vault: &Vault) -> Result<Vec<String>> {
    let all = files(vault)?;
    let texts = texts(vault, &all, "")?;
    Ok(all
        .iter()
        .filter(|(file, inside)| *inside && !crate::search::is_markdown(file) && !texts.iter().any(|t| t.contains(&key(file))))
        .map(|(file, _)| file.clone())
        .collect())
}

/// Das Werkzeug des Systems. bsdtar liest ZIP, TAR, 7z und RAR und verlässt den Zielordner nie.
fn unpacker() -> Command {
    #[cfg(target_os = "macos")]
    return Command::new("/usr/bin/bsdtar");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let mut command = Command::new(format!("{root}\\System32\\tar.exe"));
        command.creation_flags(0x0800_0000); // ohne Konsolenfenster
        return command;
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return Command::new(if Path::new("/usr/bin/bsdtar").exists() { "/usr/bin/bsdtar" } else { "/usr/bin/tar" });
}

/// Linux ohne bsdtar: GNU tar liest kein ZIP, RAR oder 7z.
fn only_gnu_tar() -> bool {
    cfg!(not(any(target_os = "macos", target_os = "windows"))) && !Path::new("/usr/bin/bsdtar").exists()
}

/// Entpackt ein ZIP ohne fremdes Werkzeug. Pfade nach außen und Verknüpfungen werden ausgelassen.
fn unzip(archive: &Path, target: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive).map_err(err)?).map_err(err)?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(err)?;
        let Some(path) = entry.enclosed_name() else { continue };
        if entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            continue;
        }
        let path = target.join(path);
        if entry.is_dir() {
            fs::create_dir_all(&path).map_err(err)?;
            continue;
        }
        fs::create_dir_all(path.parent().ok_or("Ungültiger Pfad")?).map_err(err)?;
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(err)?;
        std::io::copy(&mut entry, &mut file).map_err(err)?;
    }
    Ok(())
}

/// Entpackt `archive` (Anzeigename `name`) in einen neuen Eintrag unter `parent` und liefert ihn.
pub fn extract(archive: &Path, name: &str, parent: &Path) -> Result<PathBuf> {
    let lower = name.to_lowercase();
    let endings = [".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".tbz", ".txz", ".tar", ".zip", ".rar", ".7z", ".gz"];
    let ending = endings.iter().find(|e| lower.ends_with(**e)).ok_or("Dieses Format kann nicht entpackt werden.")?;
    let stem = name.get(..name.len() - ending.len()).filter(|s| !s.trim_matches('.').is_empty()).unwrap_or("Archiv");
    let target = Vault::unique(parent, stem);
    if *ending == ".gz" {
        // Eine einzelne gepackte Datei.
        let mut input = flate2::read::MultiGzDecoder::new(fs::File::open(archive).map_err(err)?);
        let mut output = tempfile::Builder::new().prefix(".tmp-").tempfile_in(parent).map_err(err)?;
        std::io::copy(&mut input, &mut output).map_err(|_| "Das Archiv ist beschädigt.".to_string())?;
        output.persist_noclobber(&target).map_err(err)?;
        return Ok(target);
    }
    if only_gnu_tar() && [".rar", ".7z"].contains(ending) {
        return Err("Zum Entpacken von RAR und 7z wird unter Linux das Paket libarchive-tools benötigt.".into());
    }
    fs::create_dir(&target).map_err(err)?;
    let done = if only_gnu_tar() && *ending == ".zip" {
        unzip(archive, &target).is_ok()
    } else {
        let status = unpacker().arg("-xf").arg(archive).arg("-C").arg(&target).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        status.map(|s| s.success()).unwrap_or(false)
    };
    if !done {
        // Nur der eben angelegte Ordner wird wieder entfernt.
        let _ = fs::remove_dir_all(&target);
        return Err("Das Archiv konnte nicht entpackt werden (beschädigt oder passwortgeschützt).".into());
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_with(path: &Path, names: &[&str]) {
        let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
        for name in names {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(b"x").unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn extracting_never_overwrites_or_escapes() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("ziel");
        fs::create_dir(&out).unwrap();
        let archive = dir.path().join("a.zip");
        zip_with(&archive, &["sub/ok.txt", "../raus.txt"]);
        let _ = extract(&archive, "a.zip", &out);
        assert!(!out.join("raus.txt").exists() && !dir.path().join("raus.txt").exists());

        zip_with(&archive, &["ok.txt"]);
        let first = extract(&archive, "b.zip", &out).unwrap();
        let second = extract(&archive, "b.zip", &out).unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(first.join("ok.txt")).unwrap(), b"x");
    }

    #[test]
    fn built_in_unzip_stays_inside_the_target() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("ziel");
        fs::create_dir(&out).unwrap();
        let archive = dir.path().join("a.zip");
        zip_with(&archive, &["sub/ok.txt", "../raus.txt"]);
        unzip(&archive, &out).unwrap();
        assert_eq!(fs::read(out.join("sub/ok.txt")).unwrap(), b"x");
        assert!(!dir.path().join("raus.txt").exists());
    }

    #[test]
    fn single_gzip_and_broken_archives() {
        let dir = tempfile::tempdir().unwrap();
        let gz = dir.path().join("log.gz");
        let mut writer = flate2::write::GzEncoder::new(fs::File::create(&gz).unwrap(), flate2::Compression::default());
        writer.write_all(b"hallo").unwrap();
        writer.finish().unwrap();
        assert_eq!(fs::read(extract(&gz, "log.gz", dir.path()).unwrap()).unwrap(), b"hallo");

        let bad = dir.path().join("kaputt.zip");
        fs::write(&bad, "kein zip").unwrap();
        assert!(extract(&bad, "kaputt.zip", dir.path()).is_err());
        assert!(!dir.path().join("kaputt").exists());
    }

    #[test]
    fn a_trashed_note_takes_only_its_own_attachments() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path().to_path_buf()).unwrap();
        v.create("A", "Plan", "").unwrap();
        v.attach("A/Plan.md", "Bild ü.png", b"1").unwrap();
        v.attach("A/Plan.md", "geteilt.pdf", b"2").unwrap();
        v.attach("A/Plan.md", "entfernt.txt", b"3").unwrap();
        let old = v.read("A/Plan.md").unwrap().hash;
        v.save("A/Plan.md", "<img src=\"attachments/Plan/Bild%20%C3%BC.png\">\n[g](attachments/Plan/geteilt.pdf)\n", Some(&old)).unwrap();
        v.create("", "Andere", "[g](A/attachments/Plan/geteilt.pdf)\n").unwrap();

        v.trash("A/Plan.md").unwrap();
        assert!(!v.root.join("A/attachments/Plan/Bild ü.png").exists());
        assert!(!v.root.join("A/attachments/Plan/entfernt.txt").exists());
        assert!(v.root.join("A/attachments/Plan/geteilt.pdf").exists());
        assert_eq!(size_of(&v, "Andere.md").unwrap(), (1, 1));
        assert!(unused(&v).unwrap().is_empty());

        let id = v.trash_list()[0].id.clone();
        assert_eq!(v.restore(&id).unwrap(), "A/Plan.md");
        assert_eq!(v.read_file("A/attachments/Plan/Bild ü.png").unwrap(), b"1");
        assert_eq!(v.read_file("A/attachments/Plan/entfernt.txt").unwrap(), b"3");
    }

    #[test]
    fn tidying_keeps_everything_that_is_still_mentioned() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path().to_path_buf()).unwrap();
        v.create("", "Plan", "<img src=\"attachments/Plan/a%20&amp;%20b.png\">\n").unwrap();
        v.attach("Plan.md", "a & b.png", b"1").unwrap();
        v.attach("Plan.md", "alt.png", b"22").unwrap();
        // Eine früher gelöschte Notiz, deren Datei liegen geblieben ist, muss wiederherstellbar bleiben.
        v.create("", "Weg", "").unwrap();
        v.trash("Weg.md").unwrap();
        let entry = v.root.join(".notizen/trash").join(&v.trash_list()[0].id).join("item");
        fs::write(entry, "[x](attachments/Weg/x.zip)").unwrap();
        v.attach("Weg.md", "x.zip", b"3").unwrap();

        assert_eq!(unused(&v).unwrap(), vec!["attachments/Plan/alt.png".to_string()]);
        v.trash_files(unused(&v).unwrap()).unwrap();
        assert!(unused(&v).unwrap().is_empty());
        assert!(!v.root.join("attachments/Plan/alt.png").exists());
        let item = v.trash_list().into_iter().find(|i| i.original.is_empty()).unwrap();
        assert_eq!(v.restore(&item.id).unwrap(), "");
        assert_eq!(v.read_file("attachments/Plan/alt.png").unwrap(), b"22");
    }

    #[test]
    fn renaming_keeps_other_files_and_finds_users() {
        let dir = tempfile::tempdir().unwrap();
        let v = Vault::open(dir.path().to_path_buf()).unwrap();
        v.create("Arbeit", "Plan", "").unwrap();
        let link = v.attach("Arbeit/Plan.md", "a.zip", b"1").unwrap();
        v.attach("Arbeit/Plan.md", "b.zip", b"2").unwrap();
        v.save("Arbeit/Plan.md", &format!("[a.zip]({link})\n"), Some(&v.read("Arbeit/Plan.md").unwrap().hash)).unwrap();
        v.create("", "Andere", "[x](Arbeit/attachments/Plan/a.zip)\n").unwrap();
        assert_eq!(used_by(&v, "Arbeit/attachments/Plan/a.zip").len(), 2);
        let renamed = rename(&v, "Arbeit/attachments/Plan/a.zip", "b.zip").unwrap();
        assert_ne!(renamed, "Arbeit/attachments/Plan/b.zip");
        assert_eq!(v.read_file("Arbeit/attachments/Plan/b.zip").unwrap(), b"2");
        assert!(rename(&v, &renamed, "c.md").is_err());
        assert!(rename(&v, "Arbeit/Plan.md", "c.zip").is_err());
    }
}
