import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "../..");
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const { id, version, url, manifest, download } = readJson("module.json");
const pkg = readJson("package.json");
if (pkg.name !== id || pkg.version !== version ||
    manifest !== url + "/releases/latest/download/module.json" ||
    download !== url + "/releases/download/v" + version + "/" + id + ".zip") {
  throw new Error("Check module.json release URLs, ID and package.json version");
}

const files = ["module.json", "LICENSE", "README.md"];
for (const name of ["PREGEN-REGISTRY.md", "assets", "lang", "scripts", "styles"]) {
  const dir = path.join(root, name);
  if (!fs.existsSync(dir)) continue;
  if (fs.statSync(dir).isFile()) {
    files.push(name);
    continue;
  }
  for (const rel of fs.readdirSync(dir, { recursive: true })) {
    const file = [name, ...rel.split(path.sep)].join("/");
    if (file.startsWith("scripts/tools/") || file.split("/").some(part => part.startsWith("."))) continue;
    if (fs.lstatSync(path.join(root, file)).isFile()) files.push(file);
  }
}

const release = path.join(root, "release");
fs.mkdirSync(release, { recursive: true });
const out = path.join(release, id + ".zip");
const tmp = path.join(release, id + "-" + process.pid + ".zip");
if (process.platform === "win32") {
  execFileSync("tar.exe", ["-a", "-cf", tmp, ...files.sort()], { cwd: root });
} else {
  execFileSync("zip", ["-q", "-X", tmp, ...files.sort()], { cwd: root });
}
fs.renameSync(tmp, out);
fs.copyFileSync(path.join(root, "module.json"), path.join(release, "module.json"));
console.log("Packaged", out, "and module.json for", version);
