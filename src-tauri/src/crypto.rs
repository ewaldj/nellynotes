//! Verschlüsselung im age-Format (https://age-encryption.org).
//!
//! Jede Datei ist an einen zufälligen X25519-Schlüssel des Notizordners verschlüsselt. Dieser liegt als
//! `schluessel.age` im Ordner, selbst mit dem Passwort verschlüsselt (scrypt). Damit lässt sich jede
//! Datei auch ohne diese App öffnen: `age -d -i schluessel.age -o Notiz.md Notiz.md.age`

use std::fs;
use std::path::Path;
use std::sync::Arc;

use age::secrecy::{ExposeSecret, SecretString};

use crate::vault::{Result, Vault};

pub const KEY_FILE: &str = "schluessel.age";
pub const SUFFIX: &str = ".age";

#[derive(Clone)]
pub struct Keys(Arc<age::x25519::Identity>);

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("Keys(…)")
    }
}

impl Keys {
    pub fn encrypt(&self, plain: &[u8]) -> Result<Vec<u8>> {
        age::encrypt(&self.0.to_public(), plain).map_err(|e| format!("Verschlüsseln fehlgeschlagen: {e}"))
    }

    pub fn decrypt(&self, sealed: &[u8]) -> Result<Vec<u8>> {
        age::decrypt(&*self.0, sealed).map_err(|e| format!("Entschlüsseln fehlgeschlagen: {e}"))
    }

    /// Stammt die Datei überhaupt von diesem Schlüssel? Fremde .age-Dateien bleiben unangetastet.
    pub fn is_foreign(&self, sealed: &[u8]) -> bool {
        matches!(age::decrypt(&*self.0, sealed), Err(age::DecryptError::NoMatchingKeys))
    }
}

fn check_password(password: &str) -> Result<()> {
    if password.chars().count() < 8 {
        return Err("Das Passwort braucht mindestens 8 Zeichen.".into());
    }
    Ok(())
}

fn write_key_file(root: &Path, keys: &Keys, password: &str) -> Result<()> {
    let text = format!(
        "# Schlüssel dieses Notizordners. Public key: {}\n{}\n",
        keys.0.to_public(),
        keys.0.to_string().expose_secret()
    );
    #[allow(unused_mut)]
    let mut recipient = age::scrypt::Recipient::new(SecretString::from(password.to_string()));
    // In Tests zählt nur der Ablauf, nicht die absichtlich langsame Ableitung.
    #[cfg(test)]
    recipient.set_work_factor(4);
    let sealed = age::encrypt(&recipient, text.as_bytes()).map_err(|e| format!("Verschlüsseln fehlgeschlagen: {e}"))?;
    Vault::write_atomic(&root.join(KEY_FILE), &sealed)
}

/// Erzeugt den Schlüssel eines Ordners. Ein vorhandener wird nie überschrieben.
pub fn create(root: &Path, password: &str) -> Result<Keys> {
    check_password(password)?;
    if root.join(KEY_FILE).exists() {
        return Err("Dieser Ordner ist bereits verschlüsselt.".into());
    }
    let keys = Keys(Arc::new(age::x25519::Identity::generate()));
    write_key_file(root, &keys, password)?;
    // Erst wenn sich der Schlüssel wieder öffnen lässt, wird damit verschlüsselt.
    match unlock(root, password) {
        Ok(read) if read.0.to_public().to_string() == keys.0.to_public().to_string() => Ok(keys),
        _ => {
            let _ = fs::remove_file(root.join(KEY_FILE));
            Err("Der Schlüssel konnte nicht geprüft werden.".into())
        }
    }
}

pub fn unlock(root: &Path, password: &str) -> Result<Keys> {
    let sealed = fs::read(root.join(KEY_FILE)).map_err(|_| "Die Schlüsseldatei fehlt.")?;
    let identity = age::scrypt::Identity::new(SecretString::from(password.to_string()));
    let text = age::decrypt(&identity, &sealed).map_err(|_| "Das Passwort ist falsch.")?;
    let text = String::from_utf8(text).map_err(|_| "Die Schlüsseldatei ist beschädigt.")?;
    let line = text.lines().find(|l| l.starts_with("AGE-SECRET-KEY-")).ok_or("Die Schlüsseldatei ist beschädigt.")?;
    let identity = line.trim().parse::<age::x25519::Identity>().map_err(|_| "Die Schlüsseldatei ist beschädigt.")?;
    Ok(Keys(Arc::new(identity)))
}

/// Die Dateien bleiben gleich, nur der Schlüssel wird neu verpackt.
pub fn change_password(root: &Path, old: &str, new: &str) -> Result<()> {
    check_password(new)?;
    let keys = unlock(root, old)?;
    write_key_file(root, &keys, new)
}
