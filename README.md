# NellyNotes

A simple, offline notes app for how-tos and knowledge. Every note is a plain Markdown file in a folder of your choice. No account, no cloud, no database.

## Download (version 0.49)

| System | File |
|---|---|
| macOS, Apple Silicon | [NellyNotes_0.49_macOS_AppleSilicon.dmg](https://github.com/ewaldj/nellynotes/releases/download/v0.49/NellyNotes_0.49_macOS_AppleSilicon.dmg) |
| macOS, Intel | [NellyNotes_0.49_macOS_Intel.dmg](https://github.com/ewaldj/nellynotes/releases/download/v0.49/NellyNotes_0.49_macOS_Intel.dmg) |
| Windows 10/11, 64-bit | [NellyNotes_0.49_Windows_x64-setup.exe](https://github.com/ewaldj/nellynotes/releases/download/v0.49/NellyNotes_0.49_Windows_x64-setup.exe) |
| Linux x86-64 | [NellyNotes_0.49_Linux_x64.AppImage](https://github.com/ewaldj/nellynotes/releases/download/v0.49/NellyNotes_0.49_Linux_x64.AppImage) |

The apps are not notarised or code-signed by a registered developer.

- **macOS:** drag NellyNotes to Applications and open it once. Then allow it under *System Settings → Privacy & Security → Open Anyway*. If macOS still refuses, run `xattr -cr /Applications/NellyNotes.app`.
- **Windows:** in the SmartScreen dialog choose *More info → Run anyway*.
- **Linux:** built on Debian 13; it needs an equally recent distribution and FUSE 2 (`libfuse2t64`). Run `chmod +x NellyNotes_0.49_Linux_x64.AppImage`, then start it.

## Screenshots

All data shown is made up.

![A how-to with network diagram, address table and router configuration](docs/screenshot-light.png)

![Cisco configuration with highlighting and a rollout checklist in dark mode](docs/screenshot-dark.png)

## Features

- Visual editor and Markdown source view: formatting, lists, tables, code blocks (with Cisco config highlighting), images and attachments
- Folders, tags, colours, favourites, archive, trash, version history, links between notes (`[[Title]]`), templates
- Full-text search, command palette (⌘K / Ctrl+K), dark mode
- Import: ZIP, OneNote, Evernote, Word, HTML, PDF
- Export: PDF, HTML, Markdown, ZIP
- Automatic ZIP backups with restore
- Optional encryption
- English and German user interface

## Encryption

Switch it on under *Settings → Security*. Notes, attachments, versions and trash are encrypted in the [age](https://age-encryption.org) format (`Note.md` → `Note.md.age`). File and folder names stay visible.

Each notes folder has its own random key (X25519). It is stored in `schluessel.age` inside the folder, protected by your password (scrypt). **Without the password or without this file your data is lost.**

Turning encryption on first creates an **unencrypted** backup. Delete it once you have checked the result. HTML, PDF, Markdown and ZIP exports are never encrypted.

### Decrypt without NellyNotes

Install the [age](https://github.com/FiloSottile/age) command line tool (`brew install age`, `winget install FiloSottile.age` or your Linux package manager). Open a terminal in the notes folder.

One file (age asks for your password):

```bash
age -d -i schluessel.age -o "Note.md" "Note.md.age"
```

Everything (macOS / Linux). This unpacks the key once, so you type the password only once:

```bash
age -d -o key.txt schluessel.age
```

```bash
find . -name '*.age' ! -name schluessel.age -exec sh -c 'for f; do age -d -i key.txt -o "${f%.age}" "$f"; done' sh {} +
```

```bash
rm key.txt
```

## Build from source

Requires Node.js 22 and Rust (stable), plus the Xcode Command Line Tools (macOS) or the C++ Build Tools and WebView2 (Windows).

```bash
npm ci
```

```bash
npm run tauri build
```

Tests: `npm test` and `cargo test --manifest-path src-tauri/Cargo.toml`.

## License

[GPL-3.0](LICENSE) · Ewald Jeitler · [jeitler.cc](https://www.jeitler.cc)
