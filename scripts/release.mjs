// Erhöht die Version um 0.01 und baut die Installer.
// Angezeigt wird "0.02"; die Werkzeuge verlangen drei Zahlen, dafür steht "0.2.0".
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { display, next } from "./version.mjs";

const FILES = ["package.json", "package-lock.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];
const before = new Map(FILES.map((f) => [f, readFileSync(f, "utf8")]));
const current = JSON.parse(before.get("package.json")).version;
const version = next(current);

const edit = (file, pattern, replacement) => {
  const text = readFileSync(file, "utf8");
  if (!pattern.test(text)) throw new Error(`Version in ${file} nicht gefunden`);
  writeFileSync(file, text.replace(pattern, replacement));
};

try {
  const json = /("version":\s*")[^"]+(")/;
  edit("package.json", json, `$1${version}$2`);
  edit("src-tauri/tauri.conf.json", json, `$1${version}$2`);
  // Im Lockfile steht die eigene Version zweimal ganz oben.
  edit("package-lock.json", json, `$1${version}$2`);
  edit("package-lock.json", /("packages":\s*\{\s*"":\s*\{[^}]*?"version":\s*")[^"]+(")/, `$1${version}$2`);
  edit("src-tauri/Cargo.toml", /^(version = ")[^"]+(")/m, `$1${version}$2`);
  edit("src-tauri/Cargo.lock", /(name = "notizen"\nversion = ")[^"]+(")/, `$1${version}$2`);

  console.log(`Baue Version ${display(version)} …`);
  const windows = process.platform === "win32";
  execFileSync(windows ? "npm.cmd" : "npm", ["run", "tauri", "build"], { stdio: "inherit", shell: windows, env: { ...process.env, CI: "true" } });
} catch (e) {
  // Ein fehlgeschlagener Build verbraucht keine Versionsnummer.
  for (const [file, text] of before) writeFileSync(file, text);
  console.error(`Build fehlgeschlagen, Version bleibt ${display(current)}.`);
  throw e;
}

const bundle = "src-tauri/target/release/bundle";
for (const { name: dir } of readdirSync(bundle, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  for (const file of readdirSync(`${bundle}/${dir}`)) {
    if (file.includes(`_${version}_`) && /\.(dmg|msi|exe|deb|AppImage)$/.test(file)) {
      const named = file.replace(`_${version}_`, `_${display(version)}_`);
      copyFileSync(`${bundle}/${dir}/${file}`, `${bundle}/${dir}/${named}`);
      console.log(`Installer: ${bundle}/${dir}/${named}`);
    }
  }
}
