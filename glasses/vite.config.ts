import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import manifest from "./app.json" with { type: "json" };

// The SDK network permission and the bearer destination must match, even
// when someone builds the same package for a different personal instance.
export default defineConfig(({ mode }) => {
  const { EVEN_DOT_ORIGIN } = loadEnv(mode, process.cwd(), "EVEN_DOT_");
  const url = new URL(EVEN_DOT_ORIGIN || "http://127.0.0.1:8080");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash ||
      !["/", "/v1/chat/completions"].includes(url.pathname)) {
    throw new Error("Set EVEN_DOT_ORIGIN to your private HTTPS origin or full completions URL.");
  }
  const sdk = JSON.parse(readFileSync("node_modules/@evenrealities/even_hub_sdk/package.json", "utf8"));
  if (manifest.min_sdk_version !== sdk.version) throw new Error("Update min_sdk_version in app.json.");
  return {
    base: "./",
    server: { host: "127.0.0.1", strictPort: true },
    define: { __BRIDGE_ORIGIN__: JSON.stringify(url.origin) },
    build: {
      target: "es2020",
      // SDK 0.0.16 logs raw audio events in development. Keep the PCM
      // payloads out of the phone console in packaged builds.
      rolldownOptions: { output: { minify: { compress: { dropConsole: true } } } },
    },
    plugins: [{
      name: "even-dot-manifest",
      generateBundle() {
        const license = readFileSync("../LICENSE", "utf8");
        const mit = readFileSync("node_modules/@evenrealities/even_hub_sdk/LICENSE", "utf8");
        this.emitFile({ type: "asset", fileName: "LICENSE.txt", source: license });
        this.emitFile({ type: "asset", fileName: "NOTICE.txt", source: [
          "Even Dot · GNU AGPL v3 · See LICENSE.txt",
          "Source and build instructions at https://github.com/karilaa-dev/even-dot",
          "@evenrealities/even_hub_sdk and @evenrealities/pretext · MIT",
          mit,
        ].join("\n\n") });
      },
      writeBundle() {
        const permissions = manifest.permissions.map(permission => permission.name === "network"
          ? { ...permission, whitelist: [url.origin] } : permission);
        writeFileSync("app.local.json", JSON.stringify({ ...manifest, permissions }, null, 2) + "\n");
      },
    }],
  };
});
