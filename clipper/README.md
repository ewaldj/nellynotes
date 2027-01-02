# NellyNotes Web Clipper (Firefox)

Clip the selected text, one area of a page (table, article, code block …) or the whole page.

## Install

1. Download `NellyNotes_…_WebClipper_Firefox.xpi` from the [latest release](https://github.com/ewaldj/nellynotes/releases/latest). It is signed by Mozilla and stays installed.
2. In Firefox open `about:addons`, click the gear and choose *Install Add-on From File…* (or drag the file into a Firefox window).

The add-on collects no data. It does not update itself: to update, install the newer file.

## Use

1. In NellyNotes: *Settings → Backup & tidying → Import web clips from the Downloads folder*.
2. Click the NellyNotes button in the toolbar, or right-click a page.

The clip is saved as `Downloads/NellyNotes-Clips/clip-….html`. NellyNotes imports it into the folder *Web-Clips* and deletes the file. Until then the file is not encrypted.

## Development

Load `firefox/manifest.json` temporarily via `about:debugging#/runtime/this-firefox`. To sign a new version (raise `version` in the manifest first): `npx web-ext sign --channel=unlisted --source-dir clipper/firefox`, with `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` from addons.mozilla.org.
