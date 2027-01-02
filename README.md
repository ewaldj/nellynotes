# NellyNotes

A simple, offline notes app for how-tos and knowledge. Every note is a plain Markdown file in a folder of your choice. No account, no cloud, no database.

## Download (version 0.67)

| System | File |
|---|---|
| macOS, Apple Silicon | [NellyNotes_0.67_macOS_AppleSilicon.dmg](https://github.com/ewaldj/nellynotes/releases/download/v0.67/NellyNotes_0.67_macOS_AppleSilicon.dmg) |
| macOS, Intel | [NellyNotes_0.67_macOS_Intel.dmg](https://github.com/ewaldj/nellynotes/releases/download/v0.67/NellyNotes_0.67_macOS_Intel.dmg) |
| Windows 10/11, 64-bit | [NellyNotes_0.67_Windows_x64-setup.exe](https://github.com/ewaldj/nellynotes/releases/download/v0.67/NellyNotes_0.67_Windows_x64-setup.exe) |
| Linux x86-64 | [NellyNotes_0.67_Linux_x64.AppImage](https://github.com/ewaldj/nellynotes/releases/download/v0.67/NellyNotes_0.67_Linux_x64.AppImage) |
| Firefox web clipper ([how to install](clipper/README.md)) | [NellyNotes_0.67_WebClipper_Firefox.xpi](https://github.com/ewaldj/nellynotes/releases/download/v0.67/NellyNotes_0.67_WebClipper_Firefox.xpi) |

**[Keyboard shortcuts](docs/shortcuts.md)** · **[Using the editor](docs/editor.md)**

The apps are not notarised or code-signed by a registered developer.

- **macOS:** drag NellyNotes to Applications and open it once. Then allow it under *System Settings → Privacy & Security → Open Anyway*. If macOS still refuses, run `xattr -cr /Applications/NellyNotes.app`.
- **Windows:** in the SmartScreen dialog choose *More info → Run anyway*.
- **Linux:** built on Ubuntu 22.04; it needs that or a newer distribution and FUSE 2 (`libfuse2`, on newer systems `libfuse2t64`). Run `chmod +x NellyNotes_0.67_Linux_x64.AppImage`, then start it. To extract RAR or 7z attachments, install `libarchive-tools`.

## Screenshots

All data shown is made up.

![A how-to with network diagram, tables side by side and router configuration](docs/screenshot-light.png)

![Cisco configuration with highlighting and a rollout checklist in dark mode](docs/screenshot-dark.png)

## Features

- Visual editor and Markdown source view: formatting, lists, code blocks (with Cisco config highlighting), images and attachments, see [using the editor](docs/editor.md)
- Split view: Markdown source and editor side by side, edit either one, both scroll together
- Tables: add, delete, move and select rows and columns, shade rows, set the width, place tables side by side
- Note size in the status bar; clean up attachments no note uses
- Sort each folder, all notes and favourites your way: manual drag and drop, name A–Z or Z–A, last modified, recently used
- Remembers which folders are open; folder counts include subfolders
- macOS line editing keys (Ctrl+A, E, K, Y …) and indentation in code blocks, see [keyboard shortcuts](docs/shortcuts.md)
- [Firefox web clipper](clipper/README.md) for a selection, one area or a whole page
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

## Build the Linux AppImage yourself

Tested on Debian 13 (trixie), x86-64. The AppImage runs on the distribution you build it on and on newer ones.

**1. Packages** (on Ubuntu 22.04 use `libfuse2` instead of `libfuse2t64`)

```bash
sudo apt update && sudo apt install -y curl git wget file build-essential libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libfuse2t64 xdg-utils
```

**2. Node.js 22** (with [nvm](https://github.com/nvm-sh/nvm))

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
```

```bash
source ~/.nvm/nvm.sh && nvm install 22
```

**3. Rust** (with [rustup](https://rustup.rs))

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
```

```bash
source ~/.cargo/env
```

**4. Build**

```bash
git clone https://github.com/ewaldj/nellynotes.git && cd nellynotes
```

```bash
npm ci && NO_STRIP=true npm run tauri build -- --bundles appimage
```

`NO_STRIP=true` avoids a failure of the AppImage tooling on recent distributions.

**5. Run**

```bash
chmod +x src-tauri/target/release/bundle/appimage/*.AppImage && ./src-tauri/target/release/bundle/appimage/*.AppImage
```

`AT-SPI` / `atk-bridge` warnings in the terminal are harmless. `NO_AT_BRIDGE=1` hides them (this turns off screen reader support).
