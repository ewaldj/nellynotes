//! Dateien, die in Notizen stecken: umbenennen, entpacken und finden, wer sie benutzt.

use crate::vault::{with_suffix, Result, Vault};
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
    fs::create_dir(&target).map_err(err)?;
    let done = unpacker().arg("-xf").arg(archive).arg("-C").arg(&target).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    if !done.map(|s| s.success()).unwrap_or(false) {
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
