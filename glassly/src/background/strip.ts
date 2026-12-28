import type {GlassesCapabilities, MiniappSession, RenderElement} from "@glassly/miniapp/background"
import {textProfileFor} from "@glassly/miniapp/display"
import {CHAT_DEPTH, type cards, type View} from "./cards"
import {EMOJI_SIZE, lensText, LensMeasurer} from "./icons"
import {paginate} from "./pages"

type Result = Awaited<ReturnType<MiniappSession["display"]["requestSurface"]>>
export type Strip = Extract<Result, {status: "granted"}>["surface"]

// A temporary strip occupies at most a third of the display. Never take over
// the dashboard or ask for access to another miniapp's screen or gestures.
export function stripCards(caps: GlassesCapabilities, strip: NonNullable<Strip["state"]>,
                           view: View, agent: string): ReturnType<typeof cards> {
  const {width, height, maxTextElements, maxImageElements} = strip
  const profile = textProfileFor(caps)
  const measure = new LensMeasurer(profile)
  const row = 27
  const hasTitle = maxTextElements >= 2 && height >= 2 * row + 8
  const inset = 12
  const rows = Math.max(1, Math.floor((height - 6) / row) - Number(hasTitle))
  const controls = view.kind === "listening" ? "Ask your question" : ""
  const messages = view.kind === "replies" ? view.messages : [{index: -1, text: controls || view.text}]
  const pages = paginate(messages, {measure, row, width: width - 2 * inset - 6, height: row * rows,
    maxSections: 1, bytes: profile.maxPayloadBytes - 8, images: maxImageElements, gap: 0},
    view.kind === "transcribing")
  const name = lensText(agent, false)
  return {
    pages, pulse: false,
    draw(index: number, _tick = 0, _direction = 1, reading = {}) {
      const page = pages[index]
      if (!page || maxTextElements < 1) return []
      const status = view.kind === "asking" && view.queued ? "Queued · " + view.queued :
        view.kind === "asking" ? reading.responding ? "Responding" : "Waiting for reply" :
        view.kind === "listening" ? "Listening" : view.kind === "transcribing" ? "Transcribing" :
        view.kind === "checking" ? "Checking replies" : reading.feedback ||
        (pages.length > 1 ? (index + 1) + " / " + pages.length : "")
      const frame: RenderElement[] = []
      const voice = view.kind === "listening" || view.kind === "transcribing"
      const depth = caps.display?.depth ? (voice ? 3 : CHAT_DEPTH) : undefined
      if (maxTextElements > (hasTitle ? 2 : 1)) frame.push({
        type: "rect", id: "strip", depth, box: {x: 4, y: 1, w: width - 8, h: height - 2},
        style: {fill: false, border: 1, radius: 12, color: 8},
      })
      const y = Math.max(0, Math.floor((height - (rows + Number(hasTitle)) * row) / 2))
      if (hasTitle) {
        const heading = [name, status].filter(Boolean).join("   ")
        frame.push({type: "text", id: "author", depth, text: measure.measureText(heading) <= width - inset * 2 ?
          heading : status || name, style: {font: "builtin", color: 11},
          box: {x: inset, y, w: width - inset * 2, h: row}})
      }
      const top = y + Number(hasTitle) * row
      const words = page.text.split("\n").map((line, i) => measure.paint(line, (data, offset) => {
        frame.push({type: "image", id: "strip-" + i + "-" + offset, data, depth,
          box: {x: inset + offset, y: top + i * row + 4, w: EMOJI_SIZE, h: EMOJI_SIZE}})
      }))
      frame.push({type: "text", id: "message", depth, text: words.join("\n"), style: {font: "builtin", color: 15},
        box: {x: inset, y: top, w: width - inset * 2, h: Math.min(height, rows * row)}})
      return frame
    },
  }
}
