import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { build } from "vite";
import { packageOrigins } from "./src/address.ts";

const manifest = JSON.parse(readFileSync("app.json", "utf8"));
let addresses = process.argv.slice(2);
if (!addresses.length) {
  let input = process.env.EVEN_DOT_ORIGIN ?? "";
  if (!input && process.stdin.isTTY) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try { input = await prompt.question("HTTPS server address (space-separated for several): "); }
    finally { prompt.close(); }
  }
  addresses = input.trim().split(/\s+/).filter(Boolean);
}
const origins = packageOrigins(addresses);
manifest.permissions.find(p => p.name === "network").whitelist = origins;
// The same list guards fetches in the app. It never preselects a destination.
await build({ define: { __ALLOWED_ORIGINS__: JSON.stringify(origins) } });
writeFileSync("app.local.json", JSON.stringify(manifest, null, 2) + "\n");
execFileSync(process.execPath, [
  "node_modules/@evenrealities/evenhub-cli/main.js", "pack", "app.local.json", "dist",
  "--sdk-ver", manifest.min_sdk_version, "-o", "even-dot.ehpk",
], { stdio: "inherit" });
