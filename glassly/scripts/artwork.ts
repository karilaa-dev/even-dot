// The build converts this module to JSON. Glassly gets only the selected icons
// and 4-bit glyphs, with no canvas, font loading or network dependencies.
import {readFileSync} from "node:fs"
import {join} from "node:path"

const modules = join(import.meta.dir, "../node_modules")

// Keep the artwork identical on machines with different system fonts.
process.env.DISABLE_SYSTEM_FONTS_LOAD = "1"
const {Image, createCanvas, GlobalFonts} = require("@napi-rs/canvas") as typeof import("@napi-rs/canvas")

const icons = {
  chat: ["chat-circle-dots", 21], watch: ["clock", 18], tap: ["hand-tap", 19],
  sent: ["checks", 22], mic: ["microphone", 20],
} as const

function iconArt() {
  return Object.fromEntries(Object.entries(icons).map(([key, [name, size]]) => {
    const path = join(modules, "@phosphor-icons/core/assets/bold", name + "-bold.svg")
    const svg = readFileSync(path, "utf8").replace("currentColor", "white")
    const art = new Image()
    art.src = Buffer.from(svg.replace("<svg ", '<svg width="64" height="64" '))
    const tile = createCanvas(size, size)
    const ctx = tile.getContext("2d")
    ctx.drawImage(art, 0, 0, size, size)
    // Crop transparent padding so the receipt can fit under a bubble.
    const alpha = ctx.getImageData(0, 0, size, size).data
    const rows: string[] = []
    for (let y = 0; y < size; y++) {
      let row = ""
      for (let x = 0; x < size; x++) row += Math.round(alpha[4 * (y * size + x) + 3] / 17).toString(16)
      if (/[1-9a-f]/.test(row)) rows.push(row)
    }
    if (!rows.length) throw new Error("No pixels for " + name)
    return [key, rows]
  })) as Record<keyof typeof icons, string[]>
}

function emojiArt() {
  const file = join(modules, "@fontsource/noto-emoji/files/noto-emoji-emoji-500-normal.woff2")
  if (!GlobalFonts.registerFromPath(file, "LensNoto")) throw new Error("Cannot load Noto Emoji")
  const ctx = createCanvas(22, 22).getContext("2d")
  ctx.font = "22px LensNoto"
  ctx.fillStyle = "white"
  const entries = require("unicode-emoji-json") as Record<string, {name: string}>
  const atlas: Record<string, [string, string]> = {}
  const advance = ctx.measureText("🙂").width
  for (const [emoji, entry] of Object.entries(entries)) {
    const key = emoji.replace(/\ufe0f/g, "")
    const m = ctx.measureText(key)
    const w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight
    const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent
    let ink = ""
    // Don't turn an unavailable ligature or a missing glyph into a box.
    if (w > 0 && h > 0 && m.width === advance) {
      const scale = Math.min(1, 22 / Math.max(w, h))
      ctx.clearRect(0, 0, 22, 22)
      ctx.save()
      ctx.scale(scale, scale)
      ctx.fillText(key, 11 / scale - w / 2 + m.actualBoundingBoxLeft, 11 / scale - h / 2 + m.actualBoundingBoxAscent)
      ctx.restore()
      const alpha = ctx.getImageData(0, 0, 22, 22).data
      for (let i = 3; i < alpha.length; i += 4) ink += Math.round(alpha[i] / 17).toString(16)
      if (!/[1-9a-f]/.test(ink)) ink = ""
    }
    atlas[key] = [entry.name, ink]
  }
  return atlas
}

export default {icons: iconArt(), atlas: emojiArt()}
