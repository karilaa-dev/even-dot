import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import manifest from "./app.json" with { type: "json" };

export default defineConfig(() => {
  const sdk = JSON.parse(readFileSync("node_modules/@evenrealities/even_hub_sdk/package.json", "utf8"));
  if (manifest.min_sdk_version !== sdk.version) throw new Error("Update min_sdk_version in app.json.");
  return {
    base: "./",
    server: { host: "127.0.0.1", strictPort: true },
    define: { __ALLOWED_ORIGINS__: "[]" },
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
    }],
  };
});
