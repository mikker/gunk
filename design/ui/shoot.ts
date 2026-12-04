// Screenshots of harness frames: bun design/ui/shoot.ts [outDir] [page,…] [scheme,…] [width]
// Needs the harness running (PORT, default 5190). For checking, not committed output.
import { chromium } from "../../tests/node_modules/@playwright/test";

const port = process.env.PORT ?? "5190";
const [out = "/tmp/shots", pages = "login,dashboard,item,item-share,item-files,site", schemes = "light,dark", width = "1440"] = process.argv.slice(2);
// A phone (width < 600) gets a phone's height; files are named page-scheme[-width].png.
const w = Number(width);
const viewport = { width: w, height: w < 600 ? 844 : 900 };
const suffix = width === "1440" ? "" : `-${width}`;
const browser = await chromium.launch();
const errors: string[] = [];
for (const page of pages.split(","))
  for (const scheme of schemes.split(",")) {
    const p = await browser.newPage({ viewport });
    p.on("pageerror", (e) => errors.push(`${page}/${scheme}: ${e}`));
    p.on("console", (m) => m.type() === "error" && errors.push(`${page}/${scheme}: ${m.text()}`));
    await p.goto(`http://127.0.0.1:${port}/?page=${page}&scheme=${scheme}`);
    await p.waitForSelector("html[data-ready]", { timeout: 15000 }).catch(() => errors.push(`${page}/${scheme}: not ready`));
    await p.screenshot({ path: `${out}/${page}-${scheme}${suffix}.png` });
    await p.close();
  }
await browser.close();
console.log(errors.length ? errors.join("\n") : "no errors");
