// Screenshots of harness frames: bun design/ui/shoot.ts [outDir] [look,…] [page,…] [scheme,…]
// Needs the harness running (PORT, default 5190). For checking, not committed output.
import { chromium } from "../../tests/node_modules/@playwright/test";

const port = process.env.PORT ?? "5190";
const [out = "/tmp/shots", looks = "ink-mono,ink-duo,ink-quattro,ink-geist", pages = "login,dashboard,item,item-share,item-files", schemes = "light,dark"] = process.argv.slice(2);
const browser = await chromium.launch();
const errors: string[] = [];
for (const look of looks.split(","))
  for (const page of pages.split(","))
    for (const scheme of schemes.split(",")) {
      const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      p.on("pageerror", (e) => errors.push(`${look}/${page}/${scheme}: ${e}`));
      p.on("console", (m) => m.type() === "error" && errors.push(`${look}/${page}/${scheme}: ${m.text()}`));
      await p.goto(`http://127.0.0.1:${port}/?look=${look}&page=${page}&scheme=${scheme}`);
      await p.waitForSelector("html[data-ready]", { timeout: 15000 }).catch(() => errors.push(`${look}/${page}/${scheme}: not ready`));
      await p.screenshot({ path: `${out}/${look}-${page}-${scheme}.png` });
      await p.close();
    }
await browser.close();
console.log(errors.length ? errors.join("\n") : "no errors");
