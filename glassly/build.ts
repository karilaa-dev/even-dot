import {rm} from "node:fs/promises"
import {readFileSync} from "node:fs"
import {backgroundRuntimeGuardPlugin, reactSingletonPlugin} from "@glassly/miniapp-cli/build-helpers"
import artwork from "./scripts/artwork"

await rm("./dist", {recursive: true, force: true})

const background = await Bun.build({
  entrypoints: ["./src/background/index.ts"],
  outdir: "./dist/background",
  target: "browser",
  format: "iife",
  plugins: [backgroundRuntimeGuardPlugin(import.meta.url), {
    name: "lens-artwork",
    setup(build) {
      build.onLoad({filter: /\/scripts\/artwork\.ts$/}, () => ({
        contents: JSON.stringify(artwork), loader: "json",
      }))
    },
  }],
  minify: true,
})
if (!background.success) throw new AggregateError(background.logs, "Background build failed")

const ui = await Bun.build({
  entrypoints: ["./src/ui/index.html"],
  outdir: "./dist/ui",
  target: "browser",
  plugins: [reactSingletonPlugin(import.meta.url), {
    name: "phone-icons",
    setup(build) {
      // A locally installed WebView cannot resolve paths in node_modules.
      build.onLoad({filter: /\/ui\/styles\.css$/}, async ({path}) => {
        const css = await Bun.file(path).text()
        return {loader: "css", contents: css.replace(/url\("(@phosphor-icons\/core\/assets\/bold\/[a-z-]+\.svg)"\)/g,
          (_, icon) => "url(data:image/svg+xml;base64," + readFileSync("./node_modules/" + icon, "base64") + ")")}
      })
    },
  }],
  minify: true,
})
if (!ui.success) throw new AggregateError(ui.logs, "Phone UI build failed")

// Keep notices with the installable file, including the licenses of bundled
// runtime dependencies. The Glassly SDK lists its author and license in npm.
const packages = ["@glassly/miniapp", "entities", "eventemitter3", "marked", "react", "react-dom", "scheduler",
  "@phosphor-icons/core", "@fontsource/noto-emoji", "emoji-regex", "unicode-emoji-json"]
const notices = await Promise.all(packages.map(async name => {
  const dir = "./node_modules/" + name
  const info = await Bun.file(dir + "/package.json").json()
  const license = Bun.file(dir + (name === "emoji-regex" ? "/LICENSE-MIT.txt" : "/LICENSE"))
  return name + " " + info.version + "\n" + (await license.exists() ? await license.text() : info.author + ", " + info.license)
}))
await Bun.write("./dist/NOTICE.txt", [
  "Even Dot for Glassly · AGPL-3.0 · https://github.com/karilaa-dev/even-dot",
  await Bun.file("../LICENSE").text(), ...notices,
].join("\n\n"))
