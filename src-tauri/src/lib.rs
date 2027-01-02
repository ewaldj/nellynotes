mod attachments;
mod crypto;
mod onenote;
mod search;
mod vault;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use notify::{RecursiveMode, Watcher};
use percent_encoding::percent_decode_str;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use vault::{Result, Vault, META};

#[derive(Default)]
struct Inner {
    vault: Option<Vault>,
    index: search::Index,
    watcher: Option<notify::RecommendedWatcher>,
}

#[derive(Default)]
struct AppState(Mutex<Inner>);

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

impl AppState {
    /// Alle Dateioperationen laufen nacheinander unter dieser Sperre.
    fn with<T>(&self, f: impl FnOnce(&Vault, &mut search::Index) -> Result<T>) -> Result<T> {
        let mut guard = self.0.lock().map_err(err)?;
        let inner = &mut *guard;
        let vault = inner.vault.as_ref().ok_or("Kein Notizordner geöffnet")?;
        if vault.locked() {
            return Err("Der Notizordner ist gesperrt.".into());
        }
        f(vault, &mut inner.index)
    }
}

/// Der Sicherungsordner wird nur über den Auswahldialog gesetzt, nie von der Oberfläche.
fn backup_target(app: &AppHandle) -> Result<PathBuf> {
    let file = app.path().app_config_dir().map_err(err)?.join("sicherung.txt");
    match fs::read_to_string(file) {
        Ok(saved) => Ok(PathBuf::from(saved)),
        Err(_) => {
            let documents = app.path().document_dir().map_err(err)?;
            let folder = documents.join("NellyNotes-Backup");
            // Sicherungen früherer Versionen ziehen mit um.
            let old = documents.join("Notizen-Sicherungen");
            if !folder.exists() && old.is_dir() && fs::rename(&old, &folder).is_err() {
                return Ok(old);
            }
            Ok(folder)
        }
    }
}

#[tauri::command]
fn backup_dir(app: AppHandle) -> Result<String> {
    Ok(backup_target(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
async fn choose_backup_dir(app: AppHandle) -> Result<Option<String>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let path = folder.into_path().map_err(err)?.to_string_lossy().into_owned();
    let file = app.path().app_config_dir().map_err(err)?.join("sicherung.txt");
    Vault::write_atomic(&file, path.as_bytes())?;
    Ok(Some(path))
}

#[tauri::command(async)]
fn backup(app: AppHandle, state: State<AppState>, stamp: String, keep: usize) -> Result<String> {
    // Ohne Sperre packen, damit währenddessen weiter gespeichert werden kann.
    let vault = state.with(|v, _| Ok(v.clone()))?;
    let file = vault.backup(&backup_target(&app)?, &stamp, keep)?;
    Ok(file.to_string_lossy().into_owned())
}

/// Die Sicherung wird nur über den Auswahldialog bestimmt. Liefert, wo der alte Stand jetzt liegt.
#[tauri::command]
async fn restore_backup(app: AppHandle, stamp: String) -> Result<Option<String>> {
    let chosen = app.dialog().file().set_directory(backup_target(&app)?).add_filter("ZIP", &["zip"]).blocking_pick_file();
    let Some(chosen) = chosen else { return Ok(None) };
    let archive = chosen.into_path().map_err(err)?;
    let state = app.state::<AppState>();
    // Unter der Sperre, damit währenddessen nichts gespeichert wird.
    let (root, aside) = state.with(|v, _| Ok((v.root.clone(), v.restore_backup(&archive, &stamp)?)))?;
    // Neu öffnen: Schlüssel und Suchindex gehören zum alten Stand.
    activate(&app, &state, root)?;
    Ok(Some(aside.to_string_lossy().into_owned()))
}

#[tauri::command]
fn purge_trash(state: State<AppState>, days: u32) -> Result<usize> {
    state.with(|v, _| v.purge_trash(days))
}

#[tauri::command]
fn set_history_limit(state: State<AppState>, keep: usize) -> Result<()> {
    let mut inner = state.0.lock().map_err(err)?;
    if let Some(vault) = inner.vault.as_mut() {
        vault.keep = keep.clamp(1, 500);
    }
    Ok(())
}

fn config_file(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_config_dir().map_err(err)?.join("ordner.txt"))
}

fn activate(app: &AppHandle, state: &AppState, path: PathBuf) -> Result<Opened> {
    let vault = Vault::open(path)?;
    // Verschlüsselte Bilder liefert das eigene "note:"-Protokoll entschlüsselt aus.
    if !vault.encrypted() {
        app.asset_protocol_scope().allow_directory(&vault.root, true).map_err(err)?;
    }
    let handle = app.clone();
    let root = vault.root.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            let relevant = !event.kind.is_access()
                && event.paths.iter().any(|p| {
                    p.strip_prefix(&root)
                        .map(|r| !r.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')))
                        .unwrap_or(true)
                });
            if relevant {
                let _ = handle.emit("vault-changed", ());
            }
        }
    })
    .map_err(err)?;
    watcher.watch(&vault.root, RecursiveMode::Recursive).map_err(err)?;
    let shown = vault.root.to_string_lossy().into_owned();
    Vault::write_atomic(&config_file(app)?, shown.as_bytes())?;
    let locked = vault.locked();
    let mut inner = state.0.lock().map_err(err)?;
    inner.vault = Some(vault);
    inner.index = Default::default();
    inner.watcher = Some(watcher);
    Ok(Opened { path: shown, locked })
}

#[derive(serde::Serialize)]
struct Opened {
    path: String,
    locked: bool,
}

#[tauri::command]
fn open_default(app: AppHandle, state: State<AppState>) -> Result<Opened> {
    let saved = fs::read_to_string(config_file(&app)?).ok().map(PathBuf::from).filter(|p| p.is_dir());
    let path = match saved {
        Some(p) => p,
        None => {
            // Wer schon Notizen hat, behält seinen Ordner.
            let documents = app.path().document_dir().map_err(err)?;
            let old = documents.join("Notizen");
            if old.is_dir() { old } else { documents.join("NellyNotes") }
        }
    };
    activate(&app, &state, path)
}

#[tauri::command]
async fn choose_vault(app: AppHandle) -> Result<Option<Opened>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let path = folder.into_path().map_err(err)?;
    activate(&app, &app.state::<AppState>(), path).map(Some)
}

#[tauri::command(async)]
fn list(state: State<AppState>) -> Result<search::Listing> {
    state.with(|v, i| Ok(i.scan(v)))
}

#[tauri::command(async)]
fn search_notes(state: State<AppState>, query: String, folder: String, skip: Vec<String>) -> Result<Vec<search::Hit>> {
    state.with(|v, i| Ok(i.search_in(v, &query, &folder, &skip)))
}

#[tauri::command]
fn read_note(state: State<AppState>, path: String) -> Result<vault::Note> {
    state.with(|v, _| v.read(&path))
}

#[tauri::command]
fn save_note(state: State<AppState>, path: String, content: String, base: Option<String>) -> Result<vault::SaveResult> {
    state.with(|v, _| v.save(&path, &content, base.as_deref()))
}

#[tauri::command]
fn create_note(state: State<AppState>, folder: String, title: String, content: String) -> Result<String> {
    state.with(|v, _| v.create(&folder, &title, &content))
}

#[tauri::command]
fn create_folder(state: State<AppState>, parent: String, name: String) -> Result<String> {
    state.with(|v, _| {
        let dir = Vault::unique(&v.abs(&parent)?, &vault::sanitize(&name));
        fs::create_dir_all(&dir).map_err(err)?;
        v.rel(&dir).ok_or_else(|| "Ungültiger Pfad".into())
    })
}

#[tauri::command]
fn move_attachments(state: State<AppState>, from: String, to: String) -> Result<Option<(String, String)>> {
    state.with(|v, _| v.move_attachments(&from, &to))
}

#[tauri::command]
fn relocate(state: State<AppState>, path: String, folder: String, name: String) -> Result<String> {
    state.with(|v, _| v.relocate(&path, &folder, &name))
}

#[tauri::command]
fn duplicate(state: State<AppState>, path: String) -> Result<String> {
    state.with(|v, _| v.duplicate(&path))
}

#[tauri::command]
fn trash(state: State<AppState>, path: String) -> Result<()> {
    state.with(|v, _| v.trash(&path))
}

#[derive(serde::Serialize)]
struct NoteSize {
    note: u64,
    attachments: u64,
    files: usize,
}

#[tauri::command(async)]
fn note_size(state: State<AppState>, path: String) -> Result<NoteSize> {
    let vault = current(&state)?;
    let note = fs::metadata(vault.file(&path)?).map_err(err)?.len();
    let (files, attachments) = attachments::size_of(&vault, &path)?;
    Ok(NoteSize { note, attachments, files })
}

#[derive(serde::Serialize)]
struct Unused {
    files: Vec<String>,
    bytes: u64,
}

#[tauri::command(async)]
fn unused_attachments(state: State<AppState>) -> Result<Unused> {
    let vault = current(&state)?;
    let files = attachments::unused(&vault)?;
    let bytes = files.iter().filter_map(|f| vault.file(f).ok()).filter_map(|p| fs::metadata(p).ok()).map(|m| m.len()).sum();
    Ok(Unused { files, bytes })
}

#[tauri::command]
fn trash_unused(state: State<AppState>, files: Vec<String>) -> Result<usize> {
    state.with(|v, _| {
        // Neu prüfen: seit der Anzeige kann eine Datei wieder verwendet worden sein.
        let mut still = attachments::unused(v)?;
        still.retain(|f| files.contains(f));
        let count = still.len();
        v.trash_files(still)?;
        Ok(count)
    })
}

#[tauri::command]
fn trash_list(state: State<AppState>) -> Result<Vec<vault::TrashItem>> {
    state.with(|v, _| Ok(v.trash_list()))
}

#[tauri::command]
fn restore(state: State<AppState>, id: String) -> Result<String> {
    state.with(|v, _| v.restore(&id))
}

#[tauri::command]
fn delete_forever(state: State<AppState>, id: String) -> Result<()> {
    state.with(|v, _| v.delete_forever(&id))
}

#[tauri::command]
fn history(state: State<AppState>, path: String) -> Result<Vec<vault::Version>> {
    state.with(|v, _| v.history(&path))
}

#[tauri::command]
fn history_read(state: State<AppState>, path: String, id: String) -> Result<String> {
    state.with(|v, _| v.history_read(&path, &id))
}

/// Hält die aktuelle Fassung fest, bevor sie ersetzt wird.
#[tauri::command]
fn snapshot(state: State<AppState>, path: String, content: String) -> Result<()> {
    state.with(|v, _| v.snapshot(&path, content.as_bytes(), true))
}

fn header(request: &Request, name: &str) -> Result<String> {
    let value = request.headers().get(name).ok_or("Angabe fehlt")?.to_str().map_err(err)?;
    Ok(percent_decode_str(value).decode_utf8().map_err(err)?.into_owned())
}

/// Binärdaten kommen unkodiert im Anfragekörper, damit große Dateien schnell bleiben.
#[tauri::command]
fn attach(state: State<AppState>, request: Request) -> Result<String> {
    let note = header(&request, "x-note")?;
    let name = header(&request, "x-name")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Keine Daten".into()) };
    state.with(|v, _| v.attach(&note, &name, bytes))
}

#[tauri::command]
fn read_bytes(state: State<AppState>, path: String) -> Result<Response> {
    state.with(|v, _| Ok(Response::new(v.read_file(&path)?)))
}

#[tauri::command(async)]
fn file_size(state: State<AppState>, path: String) -> Result<u64> {
    state.with(|v, _| Ok(fs::metadata(v.file(&path)?).map_err(err)?.len()))
}

/// Große Anhänge werden direkt kopiert, ohne Umweg durch die Oberfläche.
#[tauri::command(async)]
fn export_copy(state: State<AppState>, dir: State<ExportDir>, from: String, to: String) -> Result<()> {
    let base = dir.0.lock().map_err(err)?.clone().ok_or("Kein Zielordner")?;
    let target = Vault::open(base)?.abs(&to)?;
    fs::create_dir_all(target.parent().ok_or("Ungültiger Pfad")?).map_err(err)?;
    let (plain, file) = state.with(|v, _| Ok((v.abs(&from)?, v.file(&from)?)))?;
    if plain == file {
        fs::copy(file, target).map_err(err)?;
        Ok(())
    } else {
        Vault::write_atomic(&target, &state.with(|v, _| v.read_file(&from))?)
    }
}

#[tauri::command(async)]
fn open_attachment(app: AppHandle, state: State<AppState>, path: String, reveal: bool) -> Result<String> {
    let (abs, file) = state.with(|v, _| Ok((v.abs(&path)?, v.file(&path)?)))?;
    if !file.exists() {
        return Err("Die Datei wurde nicht gefunden.".into());
    }
    if reveal {
        app.opener().reveal_item_in_dir(&file).map_err(err)?;
        return Ok("revealed".into());
    }
    // Verschlüsselte Anhänge werden nie unbemerkt offen abgelegt: der Benutzer wählt das Ziel.
    if file != abs {
        let name = abs.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned();
        let Some(chosen) = app.dialog().file().set_file_name(&name).blocking_save_file() else {
            return Ok("cancelled".into());
        };
        let bytes = state.with(|v, _| v.read_file(&path))?;
        Vault::write_atomic(&chosen.into_path().map_err(err)?, &bytes)?;
        return Ok("saved".into());
    }
    if vault::is_unsafe_to_open(&abs) {
        app.opener().reveal_item_in_dir(&abs).map_err(err)?;
        return Ok("revealed".into());
    }
    app.opener().open_path(abs.to_string_lossy(), None::<&str>).map_err(err)?;
    Ok("opened".into())
}

/// „Herunterladen“: eine (entschlüsselte) Kopie an einen gewählten Ort.
#[tauri::command(async)]
fn save_attachment(app: AppHandle, state: State<AppState>, path: String) -> Result<bool> {
    let name = state.with(|v, _| Ok(v.abs(&path)?))?.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned();
    let Some(chosen) = app.dialog().file().set_file_name(&name).blocking_save_file() else { return Ok(false) };
    let bytes = state.with(|v, _| v.read_file(&path))?;
    Vault::write_atomic(&chosen.into_path().map_err(err)?, &bytes)?;
    Ok(true)
}

/// Entpackt in einen gewählten Ordner. Liefert `false`, wenn die Auswahl abgebrochen wurde.
#[tauri::command(async)]
fn extract_attachment(app: AppHandle, state: State<AppState>, path: String) -> Result<bool> {
    let (abs, file) = state.with(|v, _| Ok((v.abs(&path)?, v.file(&path)?)))?;
    let name = abs.file_name().ok_or("Ungültiger Pfad")?.to_string_lossy().into_owned();
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(false) };
    let folder = folder.into_path().map_err(err)?;
    // Verschlüsselte Archive liegen nur für die Dauer des Entpackens offen im Temp-Ordner.
    let mut temp = None;
    if file != abs {
        let mut plain = tempfile::NamedTempFile::new().map_err(err)?;
        std::io::Write::write_all(&mut plain, &state.with(|v, _| v.read_file(&path))?).map_err(err)?;
        temp = Some(plain);
    }
    let source = temp.as_ref().map_or(file.as_path(), |t| t.path());
    let done = attachments::extract(source, &name, &folder)?;
    app.opener().reveal_item_in_dir(&done).map_err(err)?;
    Ok(true)
}

#[tauri::command]
fn rename_attachment(state: State<AppState>, path: String, name: String) -> Result<String> {
    state.with(|v, _| attachments::rename(v, &path, &name))
}

#[tauri::command(async)]
fn attachment_users(state: State<AppState>, path: String) -> Result<Vec<String>> {
    state.with(|v, _| Ok(attachments::used_by(v, &path)))
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<()> {
    let ok = ["http://", "https://", "mailto:"].iter().any(|p| url.to_lowercase().starts_with(p));
    if !ok {
        return Err("Nur Web- und E-Mail-Links werden geöffnet.".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(err)
}

#[tauri::command]
fn get_meta(state: State<AppState>) -> Result<Value> {
    state.with(|v, _| {
        let bytes = v.read_file(&format!("{META}/state.json")).unwrap_or_default();
        Ok(serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    })
}

#[tauri::command]
fn set_meta(state: State<AppState>, meta: Value) -> Result<()> {
    state.with(|v, _| v.store(&format!("{META}/state.json"), &serde_json::to_vec_pretty(&meta).map_err(err)?))
}

// ---- Verschlüsselung ----

fn current(state: &AppState) -> Result<Vault> {
    state.0.lock().map_err(err)?.vault.clone().ok_or_else(|| "Kein Notizordner geöffnet".into())
}

/// Setzt oder entfernt den Schlüssel und verwirft den Index mit den Klartexten.
fn set_keys(inner: &mut Inner, root: &std::path::Path, keys: Option<crypto::Keys>) -> Result<()> {
    let vault = inner.vault.as_mut().filter(|v| v.root == root).ok_or("Der Notizordner wurde gewechselt.")?;
    vault.keys = keys;
    inner.index = Default::default();
    Ok(())
}

#[tauri::command]
fn is_encrypted(state: State<AppState>) -> Result<bool> {
    Ok(current(&state)?.encrypted())
}

/// Liefert, wie viele neu dazugekommene Klartext-Dateien dabei verschlüsselt wurden.
#[tauri::command(async)]
fn unlock(state: State<AppState>, password: String) -> Result<usize> {
    let mut vault = current(&state)?;
    // Die Ableitung dauert absichtlich; dabei nichts sperren.
    let keys = crypto::unlock(&vault.root, &password)?;
    vault.keys = Some(keys.clone());
    let mut inner = state.0.lock().map_err(err)?;
    let (done, _) = vault.encrypt_all()?;
    set_keys(&mut inner, &vault.root, Some(keys))?;
    Ok(done)
}

#[tauri::command]
fn lock(state: State<AppState>) -> Result<()> {
    let root = current(&state)?.root;
    set_keys(&mut *state.0.lock().map_err(err)?, &root, None)
}

#[derive(serde::Serialize)]
struct Encrypted {
    backup: String,
    files: usize,
    other: usize,
}

#[tauri::command(async)]
fn enable_encryption(app: AppHandle, state: State<AppState>, password: String, stamp: String) -> Result<Encrypted> {
    let mut inner = state.0.lock().map_err(err)?;
    let mut vault = inner.vault.clone().ok_or("Kein Notizordner geöffnet")?;
    if vault.encrypted() {
        return Err("Dieser Ordner ist bereits verschlüsselt.".into());
    }
    if password.chars().count() < 8 {
        return Err("Das Passwort braucht mindestens 8 Zeichen.".into());
    }
    // Ohne gelungene Sicherung wird nichts angefasst.
    let backup = vault.backup(&backup_target(&app)?, &stamp, usize::MAX)?.to_string_lossy().into_owned();
    let keys = crypto::create(&vault.root, &password)?;
    vault.keys = Some(keys.clone());
    set_keys(&mut inner, &vault.root, Some(keys))?;
    // Bricht das ab, verschlüsselt das nächste Entsperren den Rest.
    let (files, other) = vault.encrypt_all()?;
    Ok(Encrypted { backup, files, other })
}

#[tauri::command(async)]
fn disable_encryption(app: AppHandle, state: State<AppState>, password: String) -> Result<usize> {
    let mut vault = current(&state)?;
    vault.keys = Some(crypto::unlock(&vault.root, &password)?);
    let mut inner = state.0.lock().map_err(err)?;
    let done = vault.decrypt_all()?;
    set_keys(&mut inner, &vault.root, None)?;
    app.asset_protocol_scope().allow_directory(&vault.root, true).map_err(err)?;
    Ok(done)
}

#[tauri::command(async)]
fn change_password(state: State<AppState>, old: String, new: String) -> Result<()> {
    crypto::change_password(&current(&state)?.root, &old, &new)
}

/// Bilder aus verschlüsselten Ordnern: entschlüsselt nur im Arbeitsspeicher, nichts wird zwischengelagert.
fn picture(app: &AppHandle, uri_path: &str) -> tauri::http::Response<Vec<u8>> {
    let rel = percent_decode_str(uri_path.trim_start_matches('/')).decode_utf8_lossy().into_owned();
    let mime = match rel.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        "avif" => Some("image/avif"),
        _ => None,
    };
    let bytes = mime.and_then(|_| app.state::<AppState>().with(|v, _| v.read_file(&rel)).ok());
    let response = tauri::http::Response::builder().header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff");
    match (mime, bytes) {
        (Some(mime), Some(bytes)) => response.header("Content-Type", mime).body(bytes),
        _ => response.status(404).body(Vec::new()),
    }
    .unwrap_or_default()
}

/// Speichert einen Export dort, wo der Benutzer es im Systemdialog wählt.
#[tauri::command]
async fn export_file(app: AppHandle, request: Request<'_>) -> Result<bool> {
    let name = header(&request, "x-name")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Keine Daten".into()) };
    let ext = name.rsplit('.').next().unwrap_or("").to_string();
    let chosen = app.dialog().file().set_file_name(&name).add_filter(ext.to_uppercase(), &[&ext]).blocking_save_file();
    let Some(chosen) = chosen else { return Ok(false) };
    Vault::write_atomic(&chosen.into_path().map_err(err)?, bytes)?;
    Ok(true)
}

/// Zielordner für den Export ganzer Ordner wählen.
#[tauri::command]
async fn choose_export_dir(app: AppHandle, name: String) -> Result<Option<String>> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let base = folder.into_path().map_err(err)?;
    let dir = Vault::unique(&base, &vault::sanitize(&name));
    fs::create_dir_all(&dir).map_err(err)?;
    app.state::<ExportDir>().0.lock().map_err(err)?.replace(dir.clone());
    Ok(Some(dir.to_string_lossy().into_owned()))
}

#[derive(Default)]
struct ExportDir(Mutex<Option<PathBuf>>);

#[tauri::command]
fn export_into(dir: State<ExportDir>, request: Request) -> Result<()> {
    let rel = header(&request, "x-name")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Keine Daten".into()) };
    let base = dir.0.lock().map_err(err)?.clone().ok_or("Kein Zielordner")?;
    let target = Vault::open(base)?.abs(&rel)?;
    Vault::write_atomic(&target, bytes)
}

/// Vom Benutzer im Systemdialog gewählte Dateien; nur diese dürfen gelesen werden.
#[derive(Default)]
struct Imports(Mutex<Vec<PathBuf>>);

#[tauri::command]
async fn choose_import(app: AppHandle) -> Result<Vec<String>> {
    let chosen = app
        .dialog()
        .file()
        .add_filter("Importierbare Dateien", &["html", "htm", "xhtml", "mht", "mhtml", "enex", "docx", "pdf", "one", "onepkg", "zip"])
        .blocking_pick_files()
        .unwrap_or_default();
    let paths: Vec<PathBuf> = chosen.into_iter().filter_map(|f| f.into_path().ok()).collect();
    let names = paths.iter().map(|p| p.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect();
    *app.state::<Imports>().0.lock().map_err(err)? = paths;
    Ok(names)
}

fn chosen(imports: &State<Imports>, index: usize) -> Result<PathBuf> {
    imports.0.lock().map_err(err)?.get(index).cloned().ok_or_else(|| "Datei nicht gewählt".into())
}

#[tauri::command]
fn import_read(imports: State<Imports>, index: usize) -> Result<Response> {
    Ok(Response::new(fs::read(chosen(&imports, index)?).map_err(err)?))
}

#[tauri::command]
async fn import_onenote(app: AppHandle, index: usize) -> Result<Vec<onenote::ImportPage>> {
    let file = chosen(&app.state::<Imports>(), index)?;
    // Eine beschädigte Datei darf höchstens diesen Import abbrechen, nie die App.
    std::panic::catch_unwind(move || onenote::read(&file)).unwrap_or_else(|_| Err("OneNote-Datei nicht lesbar".into()))
}

/// Bilder und Dokumente, die neben einer gespeicherten Webseite liegen.
#[tauri::command]
fn import_sibling(imports: State<Imports>, index: usize, path: String) -> Result<Response> {
    let source = chosen(&imports, index)?;
    let file = vault::sibling(&source, &path)?;
    Ok(Response::new(fs::read(file).map_err(err)?))
}

#[tauri::command]
async fn export_zip(app: AppHandle, name: String, texts: Vec<(String, String)>, files: Vec<(String, String)>) -> Result<bool> {
    let chosen = app.dialog().file().set_file_name(&name).add_filter("ZIP", &["zip"]).blocking_save_file();
    let Some(chosen) = chosen else { return Ok(false) };
    let vault = app.state::<AppState>().with(|v, _| Ok(v.clone()))?;
    vault.export_zip(&chosen.into_path().map_err(err)?, &texts, &files)?;
    Ok(true)
}

#[tauri::command(async)]
fn import_zip(state: State<AppState>, imports: State<Imports>, index: usize, parent: String) -> Result<(String, Vec<String>)> {
    let file = chosen(&imports, index)?;
    let vault = state.with(|v, _| Ok(v.clone()))?;
    vault.import_zip(&file, &parent)
}

/// Ablage der Browser-Erweiterung im Download-Ordner.
fn clip_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().download_dir().map_err(err)?.join("NellyNotes-Clips"))
}

/// Nur eine Datei direkt in der Ablage, nie ein Pfad.
fn clip_file(app: &AppHandle, name: &str) -> Result<PathBuf> {
    if name.contains(['/', '\\']) || !name.ends_with(".html") {
        return Err("Ungültiger Name".into());
    }
    Ok(clip_dir(app)?.join(name))
}

#[tauri::command(async)]
fn clips(app: AppHandle) -> Result<Vec<String>> {
    let Ok(entries) = fs::read_dir(clip_dir(&app)?) else { return Ok(Vec::new()) };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.metadata().map(|m| m.is_file() && m.len() > 0 && m.len() < 100_000_000).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".html"))
        .collect();
    names.sort();
    Ok(names)
}

#[tauri::command(async)]
fn clip_read(app: AppHandle, name: String) -> Result<Response> {
    Ok(Response::new(fs::read(clip_file(&app, &name)?).map_err(err)?))
}

#[tauri::command]
fn clip_done(app: AppHandle, name: String) -> Result<()> {
    fs::remove_file(clip_file(&app, &name)?).map_err(err)
}

#[tauri::command]
fn print_window(window: tauri::WebviewWindow) -> Result<()> {
    window.print().map_err(err)
}

/// Eigenes Menü, damit ⌘Q das Fenster schließt und vorher gespeichert wird.
/// Das Standard-"Beenden" von macOS würde die App sofort beenden.
#[cfg(target_os = "macos")]
fn macos_menu(app: &AppHandle, german: bool) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as P, Submenu};
    let word = |de: &'static str, en: &'static str| if german { de } else { en };
    let about = MenuItem::with_id(app, "about", word("Über NellyNotes", "About NellyNotes"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", word("NellyNotes beenden", "Quit NellyNotes"), true, Some("CmdOrCtrl+Q"))?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(app, "NellyNotes", true, &[&about, &P::separator(app)?, &P::hide(app, None)?, &P::hide_others(app, None)?, &P::separator(app)?, &quit])?,
            &Submenu::with_items(
                app,
                word("Bearbeiten", "Edit"),
                true,
                &[&P::undo(app, None)?, &P::redo(app, None)?, &P::separator(app)?, &P::cut(app, None)?, &P::copy(app, None)?, &P::paste(app, None)?, &P::select_all(app, None)?],
            )?,
            &Submenu::with_items(app, word("Fenster", "Window"), true, &[&P::minimize(app, None)?, &P::fullscreen(app, None)?])?,
        ],
    )
}

/// Das Menü von macOS folgt der Sprache der Oberfläche.
#[tauri::command(async)]
fn set_app_icon(app: AppHandle, request: Request) -> Result<()> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Keine Daten".into()) };
    let bytes = bytes.clone();
    let stored_icon = header(&request, "x-name")? == "stored";
    // Ohne Daten gilt wieder das Icon aus dem Programmpaket.
    #[cfg(target_os = "macos")]
    {
        let (done, stored) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            use objc2::{AllocAnyThread, MainThreadMarker};
            use objc2_app_kit::{NSApplication, NSImage, NSWorkspace, NSWorkspaceIconCreationOptions};
            use objc2_foundation::{NSBundle, NSData};
            let Some(mtm) = MainThreadMarker::new() else { return };
            let image = if bytes.is_empty() { None } else { NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&bytes)) };
            let ok = if stored_icon {
                // Am Programmpaket gespeichert bleibt die Farbe auch nach dem Beenden.
                let path = NSBundle::mainBundle().bundlePath();
                !path.to_string().ends_with(".app")
                    || NSWorkspace::sharedWorkspace().setIcon_forFile_options(image.as_deref(), &path, NSWorkspaceIconCreationOptions(0))
            } else {
                // SAFETY: läuft auf dem Hauptthread; `None` stellt das Standard-Icon wieder her.
                unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(image.as_deref()) };
                true
            };
            let _ = done.send(ok);
        })
        .map_err(err)?;
        if !stored.recv().map_err(err)? {
            return Err("Die Farbe konnte nicht dauerhaft am Programm gespeichert werden.".into());
        }
    }
    // Die Farbwahl gibt es nur unter macOS.
    #[cfg(not(target_os = "macos"))]
    let _ = (app, bytes, stored_icon);
    Ok(())
}

/// Das Dock merkt sich Icons angehefteter Programme; erst ein Neustart liest sie neu ein.
#[tauri::command]
fn refresh_dock() -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        // Ein neues Änderungsdatum am Programm verwirft den alten Zwischenspeicher.
        let exe = std::env::current_exe().map_err(err)?;
        if let Some(bundle) = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")) {
            let _ = fs::File::open(bundle).and_then(|f| f.set_modified(std::time::SystemTime::now()));
        }
        std::process::Command::new("/usr/bin/killall").arg("Dock").status().map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
fn set_language(app: AppHandle, lang: String) -> Result<()> {
    #[cfg(target_os = "macos")]
    app.set_menu(macos_menu(&app, lang == "de").map_err(err)?).map_err(err)?;
    #[cfg(not(target_os = "macos"))]
    let _ = (app, lang);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(|app| macos_menu(app, false)).on_menu_event(|app, event| {
        if event.id() == "about" {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval("dispatchEvent(new Event('nelly-about'))");
            }
        }
        if event.id() == "quit" {
            match app.get_webview_window("main") {
                Some(window) => drop(window.close()),
                None => app.exit(0),
            }
        }
    });
    builder
        .register_uri_scheme_protocol("note", |ctx, request| picture(ctx.app_handle(), request.uri().path()))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .manage(ExportDir::default())
        .manage(Imports::default())
        .invoke_handler(tauri::generate_handler![
            open_default,
            set_language,
            set_app_icon,
            refresh_dock,
            is_encrypted,
            unlock,
            lock,
            enable_encryption,
            disable_encryption,
            change_password,
            backup_dir,
            choose_backup_dir,
            backup,
            restore_backup,
            purge_trash,
            set_history_limit,
            choose_vault,
            list,
            search_notes,
            read_note,
            save_note,
            create_note,
            create_folder,
            relocate,
            move_attachments,
            duplicate,
            trash,
            trash_list,
            unused_attachments,
            trash_unused,
            note_size,
            restore,
            delete_forever,
            history,
            history_read,
            snapshot,
            attach,
            read_bytes,
            file_size,
            export_copy,
            open_attachment,
            save_attachment,
            extract_attachment,
            rename_attachment,
            attachment_users,
            open_url,
            get_meta,
            set_meta,
            export_file,
            choose_export_dir,
            export_into,
            print_window,
            export_zip,
            import_zip,
            choose_import,
            import_read,
            import_onenote,
            import_sibling,
            clips,
            clip_read,
            clip_done
        ])
        .run(tauri::generate_context!())
        .expect("Start fehlgeschlagen");
}
