import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const output = process.argv[2];
if (!output) throw Error("Pass the destination directory for the Open Design project.");
const read = (name) => readFile(new URL(name, import.meta.url), "utf8");
const [page, styles, script, citrus, font, report, reportCSS] = await Promise.all([
  read("screen.html"), read("screen.css"), read("screen.js"), read("../../household/citrus.svg"),
  readFile(new URL("../../household/frank-ruhl-libre.ttf", import.meta.url)),
  read("../../admin/pilot-report.js"), read("../../admin/pilot-report.css"),
]);
const html = page.replace("/* PILOT_CSS */", () => styles + "\n" + reportCSS)
  .replace("FONT_DATA", () => font.toString("base64"))
  .replace("CITRUS_ART", () => "data:image/svg+xml;base64," + Buffer.from(citrus).toString("base64"))
  .replace("/* PILOT_SCRIPT */", () => report.replace(/^export /gm, "") + "\n" + script);
await mkdir(output, { recursive: true });
await writeFile(join(resolve(output), "index.html"), html);
await writeFile(join(resolve(output), "FrankRuhlLibre-OFL.txt"), await read("../../household/FrankRuhlLibre-OFL.txt"));
await writeFile(join(resolve(output), "REVIEW.md"), await read("REVIEW.md"));
console.log(join(resolve(output), "index.html"));
