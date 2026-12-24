import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const rootDir = path.resolve(import.meta.dirname, "../..");

function walkFiles(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "release") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, exts, out);
    else if (exts.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function flattenKeys(obj, prefix = "", out = new Set()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flattenKeys(v, key, out);
    else out.add(key);
  }
  return out;
}

// 1. Check JS / MJS syntax
const jsFiles = walkFiles(rootDir, [".js", ".mjs"]);
for (const file of jsFiles) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
}
console.log(`Syntax OK: ${jsFiles.length} JS/MJS files`);

// 2. Check module.json
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "module.json"), "utf8"));
if (manifest.id !== "cpr-agent-net" || !manifest.socket) {
  throw new Error("Invalid module.json id or socket flag");
}
console.log(`Manifest OK: ${manifest.id} v${manifest.version}`);

// 3. Check EN/RU i18n parity
const enJson = JSON.parse(fs.readFileSync(path.join(rootDir, "lang/en.json"), "utf8"));
const ruJson = JSON.parse(fs.readFileSync(path.join(rootDir, "lang/ru.json"), "utf8"));
const enKeys = flattenKeys(enJson);
const ruKeys = flattenKeys(ruJson);
const missingInRu = [...enKeys].filter((k) => !ruKeys.has(k));
const missingInEn = [...ruKeys].filter((k) => !enKeys.has(k));
if (missingInRu.length || missingInEn.length) {
  throw new Error(
    `i18n mismatch! Missing in RU: [${missingInRu.join(", ")}] | Missing in EN: [${missingInEn.join(", ")}]`,
  );
}
console.log(`Localization OK: ${enKeys.size} EN/RU keys (100% parity)`);

// 4. Check media referenced by the phone, its home page and sites.
const requiredAssets = [
  "assets/agent-wallpaper.webp",
  "assets/wallpaper-nightcity.webp",
  "assets/wallpaper-arasaka.webp",
  "assets/wallpaper-mox.webp",
  "assets/avatars/npc-viktor.webp",
  "assets/avatars/npc-rogue.webp",
  "assets/avatars/npc-regina.webp",
  "assets/avatars/npc-wakako.webp",
  "assets/avatars/npc-padre.webp",
  "assets/avatars/npc-mrhands.webp",
  "assets/posts/post-afterlife.webp",
  "assets/posts/post-ncpd-raid.webp",
  "assets/posts/post-dogtown-market.webp",
  "assets/stickers/sticker-afterlife.webp",
  "assets/stickers/sticker-eddies.webp",
  "assets/stickers/sticker-traumateam.webp",
  "assets/stickers/sticker-netrun.webp",
  "assets/audio/holocall-ringtone.mp3",
  ...["sky","radar","tower","lens","club","rescue","field","bazaar"].map(name=>"assets/nightnet/"+name+".svg"),
];
for (const rel of requiredAssets) {
  const abs = path.join(rootDir, rel);
  if (!fs.existsSync(abs) || fs.statSync(abs).size < 1000) {
    throw new Error(`Missing or empty asset: ${rel}`);
  }
}
console.log(`Assets OK: ${requiredAssets.length} media assets verified`);
