import {
  readdirSync,
  unlinkSync,
  existsSync,
  cpSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
if (existsSync("mobile/webapp/assets"))
  for (const asset of readdirSync("mobile/webapp/assets")) {
    if (
      /^(index|jsQR)-[\w-]+\.(js|css)$/.test(asset) &&
      !existsSync("dist/assets/" + asset)
    )
      unlinkSync("mobile/webapp/assets/" + asset);
  }
cpSync("dist", "mobile/webapp", { recursive: true });
const file = "mobile/webapp/index.html";
writeFileSync(
  file,
  readFileSync(file, "utf8").replace(
    /<script[^>]*registerSW\.js[^>]*><\/script>/,
    "",
  ),
);
