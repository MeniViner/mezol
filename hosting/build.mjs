import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url), out = new URL("dist/", root);
const assets = new Map();
async function asset(source, dest = source) {
  assets.set(dest, await readFile(new URL(source, root)));
}
await asset("household/index.html", "index.html");
for (
  const name of [
    "app.js",
    "model.js",
    "measure.js",
    "state.js",
    "prices.js",
    "national.js",
    "serving.js",
    "serving-plan.js",
    "cloud.js",
    "quota.js",
    "style.css",
    "board.css",
    "frank-ruhl-libre.ttf",
    "FrankRuhlLibre-OFL.txt",
    "family.json",
    "citrus.svg",
    "produce-art.svg",
  ]
) await asset("household/" + name);
await asset("public/optimizer.js");
await asset("hosting/departments.js");
await asset("hosting/daily-prices.js");
for (
  const name of [
    "manifest.webmanifest",
    "icon-180.png",
    "icon-192.png",
    "icon-512.png",
  ]
) await asset("public/" + name, name);
for (const name of ["catalog.json", "shufersal.json"]) {
  await asset("hosting/" + name, name);
}
assets.set(
  "ashkelon.json",
  gunzipSync(await readFile(new URL("ashkelon.json.gz", import.meta.url))),
);
await asset("hosting/national-directory.json","national-directory.json");
const worker = await readFile(new URL("worker.js", import.meta.url), "utf8");
const digest = createHash("sha256");
for (const [name, bytes] of assets) digest.update(name).update(bytes);
const version = digest.update(worker).digest("hex").slice(0, 16);
// Old installed workers cache the unversioned files. A fresh document must be
// able to load its own matching modules even during a worker handover.
const prefix = "releases/" + version + "/";
for (const [name, bytes] of [...assets]) {
  if (/\.(js|css|ttf)$/.test(name)) assets.set(prefix + name, bytes);
}
const shell = assets.get("index.html").toString()
  .replace("<html lang=", '<html data-release="' + version + '" lang=')
  .replace(
    /(href|src)="(\/household\/[^"]+\.(?:js|css))"/g,
    (_, attr, path) => attr + '="/' + prefix + path.slice(1) + '"',
  );
assets.set("index.html", shell);
assets.set("live/index.html", shell);
assets.set(
  "sw.js",
  worker.replace("__VERSION__", version).replace(
    "__ASSETS__",
    JSON.stringify([...assets.keys()].map((n) => "/" + n)),
  ),
);
await mkdir(out, { recursive: true });
// Visit preferences work independently of the shopper release. The meter needs a network connection.
for (const name of ["visit-consent.js", "visit-consent.css", "visit-meter.html"]) {
  await asset("hosting/" + name,name);
}
// The owner console is fetched separately and never enters the shopper's offline cache.
for (const name of ["index.html", "console.css", "app.js", "view.js", "data.js", "pilot-report.js", "pilot-report.css"]) {
  await asset("admin/" + name);
}
await asset("hosting/national-backup.json","national-backup.json");
for (const [name, bytes] of assets) {
  const file = new URL(name, out);
  await mkdir(new URL(".", file), { recursive: true });
  await writeFile(file, bytes);
}
// Retire only generated assets from the previous Hosting build.
for (
  const name of [
    "app.js",
    "main.js",
    "core.js",
    "style.css",
    "board.css",
    "frank-ruhl-libre.ttf",
    "FrankRuhlLibre-OFL.txt",
    "optimizer.js",
    "pilot-picker.js",
    "preview.js",
    "daily-prices.js",
    "sally.html",
    "sally-account.js",
    "sally-firebase.js",
    "sally-items.js",
    "sally-departments.js",
  ]
) {
  await rm(new URL(name, out), { force: true });
}
console.log("MeZol Hosting", version, fileURLToPath(out));
