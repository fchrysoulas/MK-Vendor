import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const repository = "https://github.com/fchrysoulas/MK-Vendor";
const assets = [
  "module.json", "README.md", "styles/mk-vendor.css",
  "scripts/main.js", "scripts/interaction.js", "scripts/model.js", "scripts/requests.js",
  "scripts/system.js", "scripts/trade.js", "scripts/ui.js", "scripts/view.js", "scripts/writes.js",
];

export function buildVendor(output = path.join(root, "dist"), tag) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "module.json"), "utf8"));
  const version = "v" + manifest.version;
  if (!/^v\d+\.\d+\.\d+$/.test(version) || (tag !== undefined && tag !== version)) {
    throw new Error("Release tag must match the manifest version " + version);
  }
  if (manifest.id !== "mk-vendor" || manifest.url !== repository ||
      manifest.manifest !== repository + "/releases/latest/download/module.json" ||
      manifest.download !== repository + "/releases/download/" + version + "/mk-vendor.zip") {
    throw new Error("Check the module identity and release URLs in module.json");
  }
  for (const name of assets) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size) throw new Error("Invalid package file " + name);
    if (name.endsWith(".js")) execFileSync(process.execPath, ["--check", file]);
  }
  fs.mkdirSync(output, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(output, "build-"));
  try {
    const archive = path.resolve(temporary, "mk-vendor.zip");
    const win = process.platform === "win32";
    if (win) execFileSync("tar.exe", ["-a", "-cf", archive, ...assets], { cwd: root });
    else execFileSync("zip", ["-Xq", archive, ...assets], { cwd: root });
    const read = args => execFileSync(win ? "tar.exe" : "unzip", args);
    const names = read([win ? "-tf" : "-Z1", archive]).toString().trim().split(/\r?\n/);
    if (names.length !== assets.length || !assets.every(name => names.includes(name))) {
      throw new Error("Unexpected ZIP contents");
    }
    for (const name of names) {
      const bytes = read([win ? "-xOf" : "-p", archive, name]);
      if (!bytes.equals(fs.readFileSync(path.join(root, name)))) throw new Error("ZIP mismatch for " + name);
    }
    fs.copyFileSync(archive, path.join(output, "mk-vendor.zip"));
    fs.copyFileSync(path.join(root, "module.json"), path.join(output, "module.json"));
    return { manifest, names };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { manifest, names } = buildVendor(undefined, process.argv[2]);
  console.log("Validated and packaged", manifest.id, manifest.version, "with", names.length, "files");
}
