import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("app.local.json", "utf8"));
const [origin] = manifest.permissions.find(p => p.name === "network").whitelist;
if (!origin.startsWith("https://")) {
  throw new Error("Set EVEN_DOT_ORIGIN to the HTTPS address of your bridge before packaging.");
}
execFileSync(process.execPath, [
  "node_modules/@evenrealities/evenhub-cli/main.js", "pack", "app.local.json", "dist",
  "--sdk-ver", manifest.min_sdk_version, "-o", "even-dot.ehpk",
], { stdio: "inherit" });
