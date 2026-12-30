import { chromium } from "playwright";
import { preview } from "vite";
let server = await preview({ preview: { host: "127.0.0.1", port: 5278 } });
let b = await chromium.launch({ channel: "chrome" }),
  p = await b.newPage();
p.on("pageerror", (e) => console.log(e.message));
await p.goto("http://127.0.0.1:5278/");
await p.waitForTimeout(900);
for (let width of [1280, 390]) {
  await p.setViewportSize({ width, height: 940 });
  await p.screenshot({ path: width + ".jpg" });
}
await b.close();
process.exit();
