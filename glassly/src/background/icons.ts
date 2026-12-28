import {pixelArtPng, TextMeasurer, type DisplayProfile} from "@glassly/miniapp/display"
import emojiRegex from "emoji-regex"
import artwork from "../../scripts/artwork"

export const icons = artwork.icons

// One private, fixed-width cell per emoji cluster while measuring. Reserve the
// corresponding number of spaces in the text and paint a bitmap in that gap.
// Neither the phone nor the bridge ever receives the internal cell characters.
const CELL = /[\ue000-\uefff]/g
const cells = Object.values(artwork.atlas)
const codes = new Map(Object.keys(artwork.atlas).map((key, i) => [key, String.fromCharCode(0xe000 + i)]))
const emoji = emojiRegex()
const pngs = new Map<string, string>()
export const EMOJI_SIZE = 22

export function lensText(input: string, images: boolean) {
  return input.replace(CELL, "?").replace(emoji, value => {
    const key = value.replace(/[\ufe0f\u{1f3fb}-\u{1f3ff}]/gu, "")
    const entry = artwork.atlas[key]
    return images && entry?.[1] ? codes.get(key)! : "[" + (entry?.[0] ?? "emoji") + "]"
  })
}

export function imageCount(text: string) {
  return text.match(CELL)?.length ?? 0
}

export class LensMeasurer extends TextMeasurer {
  readonly blank: string
  readonly cell: number

  constructor(profile: DisplayProfile) {
    super(profile)
    this.blank = " ".repeat(Math.ceil((EMOJI_SIZE + 2) / this.getSpaceWidth()))
    this.cell = this.measureText(this.blank)
  }

  override measureChar(ch: string) {
    const n = ch.charCodeAt(0)
    return n >= 0xe000 && n <= 0xefff ? this.cell : super.measureChar(ch)
  }

  paint(text: string, draw?: (data: string, offset: number) => void) {
    return text.replace(CELL, (marker, pos) => {
      if (draw) {
        let png = pngs.get(marker)
        if (!png) {
          const pixels = cells[marker.charCodeAt(0) - 0xe000][1]
          png = pixelArtPng(pixels.match(/.{22}/g)!)
          if (pngs.size >= 64) pngs.clear()
          pngs.set(marker, png)
        }
        draw(png, this.measureText(text.slice(0, pos)) + Math.floor((this.cell - EMOJI_SIZE) / 2))
      }
      return this.blank
    })
  }
}
