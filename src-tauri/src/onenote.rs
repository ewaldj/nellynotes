//! Liest OneNote-Dateien (.one, .onepkg) und gibt jede Seite als schlichtes HTML zurück.
//! Die Oberfläche macht daraus Markdown, wie bei den anderen Importquellen.

use base64::{engine::general_purpose::STANDARD, Engine};
use onenote_parser::contents::{Content, EmbeddedFile, Image, List, NoteTag, Outline, OutlineElement, OutlineItem, RichText, Table};
use onenote_parser::page::{Page, PageContent};
use onenote_parser::section::{Section, SectionEntry};
use onenote_parser::Parser;
use serde::Serialize;
use std::io::Read;
use std::path::Path;
use typed_path::TypedPath;

/// Größere Anhänge werden übersprungen, damit der Import den Speicher nicht sprengt.
const MAX_FILE: u64 = 100 * 1024 * 1024;

#[derive(Serialize, Default)]
pub struct ImportPage {
    pub title: String,
    pub section: String,
    pub created: String,
    pub html: String,
    pub files: Vec<ImportedFile>,
    /// Handschrift und Zeichnungen lassen sich nicht übernehmen.
    pub ink: bool,
}

#[derive(Serialize)]
pub struct ImportedFile {
    pub id: String,
    pub name: String,
    pub data: String,
}

pub fn read(file: &Path) -> Result<Vec<ImportPage>, String> {
    let text = file.to_str().ok_or("Ungültiger Pfad")?;
    let path = TypedPath::derive(text);
    let package = file.extension().is_some_and(|e| e.eq_ignore_ascii_case("onepkg"));
    let fail = |e: onenote_parser::errors::Error| format!("OneNote-Datei nicht lesbar: {e}");
    let mut pages = Vec::new();
    if package {
        let notebook = Parser::new().parse_package(path).map_err(fail)?;
        entries(notebook.entries(), &mut pages);
    } else {
        section(&Parser::new().parse_section(path).map_err(fail)?, &mut pages);
    }
    Ok(pages)
}

fn entries(list: &[SectionEntry], pages: &mut Vec<ImportPage>) {
    for entry in list {
        match entry {
            SectionEntry::Section(s) => section(s, pages),
            SectionEntry::SectionGroup(g) => entries(g.entries(), pages),
        }
    }
}

fn section(section: &Section, pages: &mut Vec<ImportPage>) {
    for series in section.page_series() {
        for page in series.pages() {
            pages.push(convert(page, section.display_name()));
        }
    }
}

fn convert(page: &Page, section: &str) -> ImportPage {
    let mut out = ImportPage { section: section.trim_end_matches(".one").to_string(), ..Default::default() };
    out.title = clean(page.title_text().unwrap_or("")).trim().to_string();
    let c = page.created_time();
    out.created = format!("{:04}-{:02}-{:02} {:02}:{:02}", c.year(), u8::from(c.month()), c.day(), c.hour(), c.minute());
    let mut html = String::new();
    // Von oben nach unten, wie auf der Seite angeordnet.
    let mut blocks: Vec<&PageContent> = page.contents().iter().collect();
    let top = |c: &PageContent| c.outline().and_then(|o| o.offset_vertical()).or_else(|| c.image().and_then(|i| i.offset_vertical())).unwrap_or(f32::MAX);
    blocks.sort_by(|a, b| top(a).total_cmp(&top(b)));
    for block in blocks {
        match block {
            PageContent::Outline(o) => outline(o, &mut html, &mut out),
            PageContent::Image(i) => image(i, &mut html, &mut out),
            PageContent::EmbeddedFile(f) => attachment(f, &mut html, &mut out),
            PageContent::Ink(_) => out.ink = true,
            _ => {}
        }
    }
    out.html = html.replace("</code></pre><pre><code>", "\n");
    out
}

fn outline(o: &Outline, html: &mut String, out: &mut ImportPage) {
    let mut elements = Vec::new();
    flatten(o.items(), &mut elements);
    render(&elements, html, out);
}

/// Gruppen dienen nur dem Einzug; ihr Inhalt zählt in der Reihenfolge.
fn flatten<'a>(items: &'a [OutlineItem], into: &mut Vec<&'a OutlineElement>) {
    for item in items {
        match item {
            OutlineItem::Element(e) => into.push(e),
            OutlineItem::Group(g) => flatten(g.outlines(), into),
        }
    }
}

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    Bullet,
    Number,
    Task,
}

fn todo(tags: &[NoteTag]) -> Option<bool> {
    tags.iter()
        .find(|t| t.definition().is_some_and(|d| format!("{:?}", d.shape()).contains("CheckBox")))
        .map(|t| t.item_status().completed())
}

fn kind(e: &OutlineElement) -> Option<(Kind, bool)> {
    let task = e.contents().iter().find_map(|c| c.rich_text().and_then(|r| todo(r.note_tags())));
    if let Some(done) = task {
        return Some((Kind::Task, done));
    }
    let list: &List = e.list_contents().first()?;
    // Das Ersatzzeichen U+FFFD steht für die laufende Nummer.
    Some((if list.list_format().contains(&'\u{fffd}') { Kind::Number } else { Kind::Bullet }, false))
}

/// Festbreitenschrift im ganzen Absatz: Befehle und Konfigurationen. Eingerückte Zeilen darunter
/// gehören dazu. Leere Absätze liefern eine leere Zeile.
fn code_lines(e: &OutlineElement, depth: usize) -> Option<Vec<String>> {
    if !e.list_contents().is_empty() {
        return None;
    }
    let mut lines = Vec::new();
    for content in e.contents() {
        let Content::RichText(text) = content else { return None };
        if todo(text.note_tags()).is_some() {
            return None;
        }
        let fixed = |font: Option<&str>| {
            font.is_some_and(|f| ["Consolas", "Courier", "Lucida Console", "Menlo", "Monaco", "Source Code"].iter().any(|m| f.starts_with(m)))
        };
        let plain = clean(text.text());
        let mono = if text.text_run_formatting().is_empty() {
            fixed(text.paragraph_style().font())
        } else {
            text.text_run_formatting().iter().all(|s| fixed(s.font().or(text.paragraph_style().font())))
        };
        if !mono && !plain.trim().is_empty() {
            return None;
        }
        lines.extend(plain.split(['\u{b}', '\n']).map(|l| format!("{}{l}", "  ".repeat(depth))));
    }
    let mut children = Vec::new();
    flatten(e.children(), &mut children);
    for child in children {
        lines.extend(code_lines(child, depth + 1)?);
    }
    Some(lines)
}

fn render(elements: &[&OutlineElement], html: &mut String, out: &mut ImportPage) {
    let mut open: Option<Kind> = None;
    let mut code: Vec<String> = Vec::new();
    let close = |html: &mut String, open: &mut Option<Kind>| {
        if let Some(k) = open.take() {
            html.push_str(if k == Kind::Number { "</ol>" } else { "</ul>" });
        }
    };
    for e in elements {
        if let Some(lines) = code_lines(e, 0) {
            let blank = lines.iter().all(|l| l.trim().is_empty());
            // Eine Leerzeile beginnt keinen Block, unterbricht aber auch keinen.
            if !blank {
                close(html, &mut open);
            }
            if !blank || !code.is_empty() {
                code.extend(lines);
            }
            continue;
        }
        flush_code(html, &mut code);
        let item = kind(e);
        if open != item.map(|i| i.0) {
            close(html, &mut open);
        }
        if let Some((k, done)) = item {
            if open.is_none() {
                html.push_str(match k {
                    Kind::Bullet => "<ul>",
                    Kind::Number => "<ol>",
                    Kind::Task => "<ul data-type=\"taskList\">",
                });
                open = Some(k);
            }
            if k == Kind::Task {
                html.push_str(&format!("<li data-type=\"taskItem\" data-checked=\"{done}\">"));
            } else {
                html.push_str("<li>");
            }
        }
        for content in e.contents() {
            match content {
                Content::RichText(t) => paragraph(t, item.is_some(), html),
                Content::Table(t) => table(t, html, out),
                Content::Image(i) => image(i, html, out),
                Content::EmbeddedFile(f) => attachment(f, html, out),
                Content::Ink(_) => out.ink = true,
                _ => {}
            }
        }
        let mut children = Vec::new();
        flatten(e.children(), &mut children);
        render(&children, html, out);
        if item.is_some() {
            html.push_str("</li>");
        }
    }
    close(html, &mut open);
    flush_code(html, &mut code);
}

fn flush_code(html: &mut String, code: &mut Vec<String>) {
    while code.last().is_some_and(|l| l.trim().is_empty()) {
        code.pop();
    }
    if !code.is_empty() {
        html.push_str(&format!("<pre><code>{}</code></pre>", escape(&code.join("\n"))));
        code.clear();
    }
}

fn paragraph(text: &RichText, in_list: bool, html: &mut String) {
    let body = inline(text);
    if body.is_empty() {
        return;
    }
    let style = text.paragraph_style().style_id().unwrap_or("").to_ascii_lowercase();
    let tag = match style.as_str() {
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if !in_list => style.as_str(),
        _ => "p",
    };
    html.push_str(&format!("<{tag}>{body}</{tag}>"));
}

/// Der Text mit Fett, Kursiv usw. und Links. Die Grenzen der Abschnitte zählen in UTF-16.
fn inline(text: &RichText) -> String {
    let units: Vec<u16> = text.text().encode_utf16().collect();
    let mut bounds: Vec<usize> = text.text_run_indices().iter().map(|&i| (i as usize).min(units.len())).collect();
    bounds.push(units.len());
    let styles = text.text_run_formatting();
    let (mut start, mut marker, mut html) = (0, String::new(), String::new());
    for (n, end) in bounds.into_iter().enumerate() {
        let part = String::from_utf16_lossy(&units[start..end.max(start)]);
        start = end.max(start);
        let style = styles.get(n).unwrap_or(text.paragraph_style());
        if style.hidden() {
            marker.push_str(&part);
            continue;
        }
        // Der versteckte Abschnitt davor trägt die Adresse des Links.
        let url = marker.strip_prefix("\u{fddf}HYPERLINK \"").and_then(|s| s.strip_suffix('"')).map(str::to_string);
        marker.clear();
        let mut piece = escape(&clean(&part)).replace('\u{b}', "<br>");
        if piece.is_empty() {
            continue;
        }
        for (on, tag) in [
            (style.bold(), "strong"),
            (style.italic(), "em"),
            (style.underline() && url.is_none(), "u"),
            (style.strikethrough(), "s"),
            (style.superscript(), "sup"),
            (style.subscript(), "sub"),
        ] {
            if on {
                piece = format!("<{tag}>{piece}</{tag}>");
            }
        }
        if let Some(url) = url {
            piece = format!("<a href=\"{}\">{piece}</a>", escape(&url));
        }
        html.push_str(&piece);
    }
    if html.replace("<br>", "").trim().is_empty() {
        html.clear();
    }
    html
}

fn table(t: &Table, html: &mut String, out: &mut ImportPage) {
    html.push_str("<table>");
    for (n, row) in t.contents().iter().enumerate() {
        let tag = if n == 0 { "th" } else { "td" };
        html.push_str("<tr>");
        for cell in row.contents() {
            html.push_str(&format!("<{tag}>"));
            let elements: Vec<&OutlineElement> = cell.contents().iter().collect();
            render(&elements, html, out);
            html.push_str(&format!("</{tag}>"));
        }
        html.push_str("</tr>");
    }
    html.push_str("</table>");
}

/// Liest einen Anhang ein und liefert seine Kennung.
fn keep(out: &mut ImportPage, name: String, reader: impl Read) -> Option<String> {
    let mut data = Vec::new();
    reader.take(MAX_FILE + 1).read_to_end(&mut data).ok()?;
    if data.is_empty() || data.len() as u64 > MAX_FILE {
        return None;
    }
    let id = format!("one{}", out.files.len());
    out.files.push(ImportedFile { id: id.clone(), name, data: STANDARD.encode(data) });
    Some(id)
}

fn image(i: &Image, html: &mut String, out: &mut ImportPage) {
    let extension = i.extension().unwrap_or("png").trim_start_matches('.').to_string();
    let name = i.image_filename().map(str::to_string).filter(|n| n.contains('.')).unwrap_or_else(|| format!("image {}.{extension}", out.files.len() + 1));
    if let Some(id) = i.read().and_then(|r| keep(out, clean(&name), r)) {
        html.push_str(&format!("<p><img src=\"en:{id}\" alt=\"{}\"></p>", escape(&clean(i.alt_text().unwrap_or("")))));
    }
}

fn attachment(f: &EmbeddedFile, html: &mut String, out: &mut ImportPage) {
    let name = clean(f.filename());
    let name = if name.is_empty() { format!("file {}", out.files.len() + 1) } else { name };
    if let Some(id) = keep(out, name.clone(), f.read()) {
        html.push_str(&format!("<p><a href=\"en:{id}\">{}</a></p>", escape(&name)));
    }
}

fn clean(text: &str) -> String {
    text.chars().filter(|&c| c == '\u{b}' || c == '\t' || c == '\n' || (!c.is_control() && c != '\u{fddf}' && c != '\u{fffc}')).collect()
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_other_files() {
        let d = tempfile::tempdir().unwrap();
        for name in ["kaputt.one", "kaputt.onepkg"] {
            std::fs::write(d.path().join(name), b"das ist keine OneNote-Datei").unwrap();
            assert!(read(&d.path().join(name)).is_err());
        }
    }

    /// Von Hand mit echten Dateien: ONE_DIR=/ordner cargo test --release reads_real_files -- --ignored --nocapture
    #[test]
    #[ignore]
    fn reads_real_files() {
        let (mut good, mut pages, mut files, mut ink, mut empty) = (0, 0, 0, 0, 0);
        for entry in std::fs::read_dir(std::env::var("ONE_DIR").unwrap()).unwrap().flatten() {
            let path = entry.path();
            if !path.extension().is_some_and(|e| e == "one" || e == "onepkg") {
                continue;
            }
            match std::panic::catch_unwind(|| read(&path)) {
                Ok(Ok(p)) => {
                    good += 1;
                    pages += p.len();
                    files += p.iter().map(|x| x.files.len()).sum::<usize>();
                    ink += p.iter().filter(|x| x.ink).count();
                    empty += p.iter().filter(|x| x.html.is_empty()).count();
                }
                Ok(Err(e)) => println!("FEHLER {:?}: {e}", path.file_name().unwrap()),
                Err(_) => println!("ABSTURZ {:?}", path.file_name().unwrap()),
            }
        }
        println!("{good} Dateien gelesen, {pages} Seiten, {files} Anhänge/Bilder, {ink} mit Handschrift, {empty} leere Seiten");
    }
}
