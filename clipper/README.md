# NellyNotes Web Clipper (Firefox)

Clip the selected text, one area of a page (table, article, code block …) or the whole page.

1. In NellyNotes: *Settings → Backup & tidying → Import web clips from the Downloads folder*.
2. In Firefox open `about:debugging#/runtime/this-firefox`, choose *Load Temporary Add-on…* and select `firefox/manifest.json` (or the downloaded ZIP file).
3. Click the NellyNotes button in the toolbar, or right-click a page.

The clip is saved as `Downloads/NellyNotes-Clips/clip-….html`. NellyNotes imports it into the folder *Web-Clips* and deletes the file. Until then the file is not encrypted.

A temporary add-on disappears when Firefox is closed. To install it permanently it has to be signed by Mozilla (addons.mozilla.org, "unlisted"), or use Firefox Developer Edition / ESR with `xpinstall.signatures.required` set to `false`.
