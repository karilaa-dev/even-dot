import type {GlassesCapabilities, RenderElement} from "@glassly/miniapp/background"
import {pixelArtPng, pixelArtSize, textBoxLines, textProfileFor} from "@glassly/miniapp/display"
import type {DotMessage, FollowState} from "../shared/channels"
import {EMOJI_SIZE, icons, imageCount, lensText, LensMeasurer} from "./icons"
import {paginate, type Section} from "./pages"

export type Status = "listening" | "transcribing" | "asking" | "checking" | "notice" | "error"
export type Conversation = {question?: string; messages: DotMessage[]}
export type View = {kind: Status; text: string; context?: DotMessage[]; queued?: number; docked?: boolean} | ({kind: "replies"} & Conversation)
interface Reading {
  held?: boolean
  follow?: FollowState
  responding?: boolean
  feedback?: string
}

const TITLES: Record<Status, string> = {
  listening: "Listening", transcribing: "Transcribing",
  asking: "Waiting for reply", checking: "Checking replies", notice: "Even Dot", error: "Even Dot",
}

// Stereo offsets in canvas pixels. The background recedes while the mic is up.
export const CHAT_DEPTH = 0
const DEPTH = {listening: 8, transcribing: 5, notice: 2, error: 2,
  asking: CHAT_DEPTH, checking: CHAT_DEPTH, replies: CHAT_DEPTH}

export function cards(caps: GlassesCapabilities, view: View, agent = "Dot") {
  const display = caps.display
  const profile = textProfileFor(caps)
  const width = display?.width ?? profile.displayWidthPx
  const height = display?.height ?? profile.displayHeightPx ?? 288
  const budget = display?.maxTextElements ?? 1
  const framed = display?.canPosition && display.shapes?.includes("rect") &&
    budget >= 6 && width >= 440 && height >= 200
  const rich = framed && budget >= 24
  const builtin = display?.animation && caps.modelName === "Even Realities G2"
  const row = builtin ? 27 : profile.lineHeightPx ?? 32
  const font = builtin ? "builtin" : "default"
  const measure = new LensMeasurer(profile)
  const max = display?.maxImagePx
  const images = framed && (!max || Math.min(max.width, max.height) >= EMOJI_SIZE)
    ? display.maxImageElements ?? 0 : 0
  const size = (text: string) => measure.measureText(text)
  function clip(text: string, limit: number, more = false) {
    if (!more && size(text) <= limit) return text
    const chars = Array.from(text)
    while (chars.length && size(chars.join("") + "…") > limit) chars.pop()
    return chars.join("").trimEnd() + "…"
  }

  const kind = view.kind
  const voice = kind === "listening" || kind === "transcribing"
  const busy = kind === "asking" || kind === "checking"
  const chat = kind === "replies" || busy
  const pulse = !!(rich && display.animation && (voice || busy))
  const depth = DEPTH[kind]
  const edge = 22
  const pad = 14
  const inset = rich ? 4 : 0
  const gap = 8
  const top = Math.max(42, row + 4)
  const space = Math.max(row, height - 2 * top)
  const docked = voice && view.docked && framed
  const panel = docked ? width - 40 : Math.min(width - 32, kind === "listening" ? 288 : voice ? 492 : width)
  const body = !framed ? width : chat ? width - 2 * (edge + pad) - 32 : panel - 44
  const box = textBoxLines(profile, {w: body, h: height})
  const layout = {
    measure, row, gap: gap + inset * 2, width: Math.max(1, Math.min(profile.displayWidthPx, box.maxWidthPx) - 8),
    height: framed ? Math.max(row, space - inset * 2) : Math.max(1, box.maxLines - 1) * row,
    // A bordered stock text element also carries two leading spaces per row.
    bytes: profile.maxPayloadBytes - (!framed ? 64 : rich ? 4 : 2 * box.maxLines + 4),
    maxSections: framed ? 3 : 1,
    images,
  }

  // Keep the outgoing message at the right edge of the first screen. Reserve
  // space for its bubble only there, leaving later pages free for long replies.
  const prompt = kind === "asking" ? view.text : kind === "replies" ? view.question : ""
  const question = framed && prompt ? paginate([{index: -1, text: prompt}], {
    ...layout, images: Math.max(0, images - 1), width: Math.min(layout.width, Math.floor(width * .75)),
  }) : []
  const lines = question[0]?.sections[0]?.rows ?? []
  const maxRows = Math.min(kind === "asking" ? 3 : 2, Math.max(1, Math.floor((space - 4 * inset - gap) / row) - 1))
  const outgoing = lines.slice(0, maxRows).map(r => r.text)
  if (outgoing.length && (lines.length > maxRows || question.length > 1)) {
    const n = outgoing.length - 1
    outgoing[n] = clip(outgoing[n], Math.floor(width * .75), true)
  }
  const reserved = outgoing.length ? outgoing.length * row + 2 * inset + gap : 0
  const firstImages = images - imageCount(outgoing.join(""))
  const available = Math.max(row, layout.height - reserved)
  const messages = kind === "replies" ? view.messages : [{index: -2, text: view.text}]
  const room = chat || !framed ? layout.height : docked ? row : voice ? row * (rich ? 3 : 2) : Math.max(row, height - 114)
  const pages = paginate(messages, {...layout, firstHeight: chat ? available : room, height: room,
    firstImages: chat ? firstImages : images}, kind === "transcribing")
  if (busy) pages.length = 1
  const context = framed && busy && view.context?.length ?
    paginate(view.context.slice(-2), {...layout, images: firstImages, height: available, maxSections: 2}).at(-1)?.sections ?? [] : []

  function draw(index: number, tick = 0, direction = 1, reading: Reading = {}): RenderElement[] {
    const {held, follow = "off", responding, feedback} = reading
    const page = pages[index]
    if (!page) return []
    const title = chat || (!voice && agent !== "Dot") ? clip(lensText(agent, false), Math.max(90, width - 345)) : TITLES[kind]
    const status = kind === "asking" && view.queued ? "Queued · " + view.queued :
      kind === "asking" && responding ? "Responding" : busy ? TITLES[kind] : ""
    const more = index + 1 < pages.length
    const count = pages.length > 1 ? (index + 1) + " / " + pages.length : ""
    if (!framed) {
      const body = kind === "listening" ? "Ask your question" : page.text
      const heading = [title, kind === "replies" ? messages.length + (messages.length === 1 ? " message" : " messages") : status,
        count].filter(Boolean).join("   ")
      return [{id: "dot", type: "text", box: {x: 0, y: 0, w: width, h: height}, text: heading + "\n" + body}]
    }

    const elements: RenderElement[] = []
    const emojiCount = (chat && !index ? images - firstImages : 0) +
      imageCount(busy ? context.map(s => s.text).join("") : page.text)
    let imageSlots = (display.maxImageElements ?? 0) - emojiCount
    function put(el: RenderElement, plane = depth, dy = 18, ms = 225) {
      if (display?.depth) el.depth = plane
      if (display?.animation) el.transition = {durationMs: ms, easing: "ease-out", enter: {dy}}
      elements.push(el)
    }
    function rect(id: string, x: number, y: number, w: number, h: number, color: number,
                  radius = 0, plane = depth, outline = false) {
      put({id, type: "rect", box: {x, y, w, h}, style: {color, radius, fill: !outline, border: outline ? 1 : 0}}, plane)
    }
    function label(id: string, text: string, x: number, y: number, color: number, plane = depth) {
      const w = Math.min(size(text) + 12, width - x - Math.abs(plane))
      put({id, type: "text", box: {x, y, w, h: row}, text, style: {color, font}}, plane)
    }
    function icon(key: keyof typeof icons, x: number, y: number, plane = 0) {
      const rows = icons[key]
      const {w, h} = pixelArtSize(rows)
      if (imageSlots <= 0 || (max && (w > max.width || h > max.height))) return false
      imageSlots--
      put({type: "image", id: "icon-" + key, box: {x, y, w, h}, data: pixelArtPng(rows)}, plane)
      return true
    }
    function lineText(id: string, value: string, x: number, y: number, plane: number) {
      return measure.paint(value, (data, offset) => {
        put({type: "image", id: id + "-emoji-" + offset, data,
          box: {x: x + offset, y: y + Math.round((row - EMOJI_SIZE) / 2) + (builtin ? 3 : 0),
            w: EMOJI_SIZE, h: EMOJI_SIZE}}, plane, direction * 18)
      })
    }
    function wave(cx: number, cy: number, large: boolean) {
      for (let i = 0; i < 9; i++) {
        const offset = i - 4
        const intensity = (1 - Math.abs(offset) / 4.5) * (.7 + .3 * Math.cos(i * 2.1 + tick * 1.7))
        const half = 2 + Math.round((large ? 16 : 10) * intensity)
        const bar = {x: cx + offset * (large ? 8 : 6) - 2, y: cy - half, w: 4, h: 2 * half}
        put({id: "wave" + i, type: "rect", box: bar, style: {fill: true, radius: 2, color: 15 - Math.abs(offset)}}, depth + 1, 14, 310)
      }
    }

    if (docked) {
      // Keep dictation in the bottom third even for a long question.
      // Pagination in tail mode keeps the newest spoken words visible.
      const padY = rich ? 7 : 2
      const h = (kind === "listening" ? row : 2 * row) + 2 * padY
      const x = 20, y = height - h - 12
      rect("panel", x, y, panel, h, 12, 16, depth - 1, true)
      if (rich) wave(x + 42, y + 7 + Math.round(row / 2), false)
      const mic = !rich && icon("mic", x + 14, y + padY + Math.round((row - 18) / 2), depth)
      label("title", title, x + (rich ? 78 : mic ? 42 : 16), y + padY, 15)
      label("action", "Tap to cancel", x + panel - 18 - size("Tap to cancel"), y + padY, 12)
      if (kind === "transcribing") {
        const top = y + padY + row
        const text = lineText("words", page.text, x + 22, top, depth + 1)
        put({type: "text", id: "words", box: {x: x + 22, y: top, w: body, h: row},
          text, style: {font: "builtin", color: 15}}, depth + 1)
      }
      return elements
    }

    if (!chat) {
      const rows = page.sections[0]?.rows.length || 1
      const h = Math.min(height - 20, kind === "listening" ? rich ? 132 : 104 : 90 + rows * row)
      const x = Math.round((width - panel) / 2)
      const y = voice ? height - h - 18 : Math.round((height - h) / 2)
      rect("panel", x, y, panel, h, voice ? 11 : 7, 22, depth - 1, true)
      if (kind === "listening") {
        if (rich) wave(Math.round(width / 2), y + 32, true)
        const mic = !rich && icon("mic", Math.round((width - size(title)) / 2) - 36, y + 17, depth)
        label("title", title, Math.round((width - size(title)) / 2) + (mic ? 4 : 0), y + (rich ? 53 : 10), 15)
        label("action", "Tap to cancel", Math.round((width - size("Tap to cancel")) / 2), y + h - 44, 10)
      } else {
        if (rich && voice) wave(x + 48, y + 27, false)
        const mic = voice && !rich && icon("mic", x + 22, y + 17, depth)
        label("title", title, x + (rich && voice ? 88 : mic ? 48 : 22), y + 10, 15)
        const words = page.text.split("\n").map((line, i) =>
          lineText("words-" + i, line, x + 22, y + 45 + i * row, depth + 1))
        put({type: "text", id: "words", box: {x: x + 22, y: y + 45, w: body, h: rows * row},
          text: words.join("\n"), style: {font: "builtin", color: 15}}, depth + 1)
        const action = voice ? "Tap to cancel" : "Tap to dismiss"
        label("action", action, x + panel - 22 - size(action), y + h - 40, 10)
      }
      return elements
    }

    const right = width - edge
    const header = 6
    const showChatIcon = imageSlots > (kind === "replies" && !index && outgoing.length ? 1 : 0)
    const titleX = showChatIcon ? edge + 28 : edge
    if (rich) {
      rect("frame", 5, 5, width - 10, height - 10, 7, 22, -1, true)
      label("agent", title, titleX, header, 15, 0)
      if (status) {
        const statusX = titleX + size(title) + 20
        label("status", status, statusX, header, 11, 0)
        for (let i = 0; i < 3; i++) {
          const lit = i === tick % 3
          rect("wait" + i, statusX + size(status) + 14 + i * 13, header + (lit ? 9 : 15), 7, 7, lit ? 15 : 8, 4)
        }
      }
    } else {
      // Reuse the title's native text border as the outside frame. Indent
      // pre-wrapped text to leave room for the icon without a separate rect.
      const caption = (showChatIcon ? "       " : "  ") + title + (status ? "    " + status : "")
      put({type: "text", id: "agent", box: {x: 5, y: 5, w: width - 10, h: height - 10},
        text: caption, style: {font: "builtin", border: 1, radius: 22, color: 13}}, 0)
    }
    if (showChatIcon) icon("chat", edge, header + 7)

    // A wrapped paragraph shares one outline. Consecutive replies have
    // separate outlines, with the sender's side indicated by alignment.
    let y = top
    const mark = pixelArtSize(icons.sent)
    const receiptX = right - pad - mark.w
    let receiptY: number | undefined
    function bubble(id: string, texts: string[], mine: boolean, section?: Section) {
      const ink = Math.max(...texts.map(size))
      const w = Math.min(body, Math.ceil(ink) + 6)
      const h = texts.length * row
      const x = mine ? right - w - pad : edge + pad
      if (rich) rect(id + "edge", x - pad, y, w + pad * 2, h + inset * 2, mine ? 11 : 7, 14, depth, true)
      // The built-in face leaves more leading above its baseline than below.
      const textY = y + inset - (builtin ? 3 : 0)
      const box = rich ? {x, y: textY, w, h} : {x: x - pad, y, w: w + pad * 2, h}
      const words = texts.map((line, i) => lineText(id + "-" + i, rich ? line : "  " + line,
        box.x, textY + i * row, depth))
      put({type: "text", id, box, text: words.join("\n"),
        style: {font: "builtin", color: !mine && busy ? 9 : 15, breakMode: "word",
          ...(!rich && {border: 1, radius: 14})}}, depth, direction * 18)
      if (mine && kind === "replies") receiptY = y + h + 2 * inset + 4
      else if (receiptY !== undefined && y < receiptY + mark.h + 3 && x + w + pad + 6 > receiptX) {
        receiptY = undefined
      }
      if (section && !busy) {
        for (const [r, line] of section.rows.entries()) {
          for (const [i, accent] of line.accents.entries()) {
            if ((rich && elements.length - emojiCount >= budget - 9) || !accent.width) break
            const name = id + "r" + r + "a" + i
            const {style, text, width} = accent
            const start = x + accent.x
            const lineTop = textY + r * row
            if (!rich) {
              // Stock G2 has no spare text slots for shapes. Use a spare
              // bitmap for the underline, reserving emoji and the receipt.
              if (style !== "link" || imageSlots <= Number(receiptY !== undefined)) continue
              const w = Math.min(Math.ceil(width), max?.width ?? Infinity)
              if (w < 1 || (max && max.height < 2)) continue
              const ink = "e".repeat(w)
              put({type: "image", id: name, data: pixelArtPng([ink, ink]),
                box: {x: box.x + size("  ") + accent.x, y: lineTop + row - 5, w, h: 2}})
              imageSlots--
              continue
            }
            if (style === "strong" || style === "heading") label(name, measure.paint(text), start + 1, lineTop, 15)
            else {
              const offset = style === "del" ? Math.round(row * .55) : row - 1
              rect(name, start, lineTop + offset, width, style === "link" ? 2 : 1, style === "link" ? 14 : 8)
            }
          }
        }
      }
      y += h + inset * 2 + gap
    }
    if (index === 0 && outgoing.length) {
      for (const s of context) bubble("past" + s.message, s.rows.map(r => r.text), false)
      bubble("you", outgoing, true)
    }
    if (kind === "replies") {
      for (const s of page.sections) bubble("m" + s.message + "p" + s.part, s.rows.map(r => r.text), false, s)
    }
    if (receiptY !== undefined && receiptY + mark.h < height - 41) icon("sent", receiptX, receiptY, depth)
    const action = held ? "Tap to resume" : more ? "Tap to hold" : "Tap to dismiss"
    const note = feedback || (count ? count + (held ? "   Paused" : more ? "   Auto" : "") :
      kind === "replies" && follow !== "off" ? follow === "checking" ? "Checking for more" :
        follow === "retrying" ? "Reconnecting…" : "Watching for replies" : "")
    const footer = height - 41
    const left = note && icon("watch", edge, footer + 9) ? edge + 24 : edge
    const actionX = right - size(action)
    if (rich || !note) {
      if (note) label("note", note, left, footer, 10, 0)
      icon("tap", actionX - 23, footer + 9)
      label("action", action, actionX, footer, 11, 0)
    } else {
      const spaces = Math.max(3, Math.floor((actionX - left - size(note)) / size(" ")))
      const text = note + " ".repeat(spaces) + action
      const start = left + size(note + " ".repeat(spaces))
      if (spaces >= 5) icon("tap", start - 23, footer + 9)
      put({type: "text", id: "action", box: {x: left, y: footer, w: width - left - 6, h: row},
        text, style: {font: "builtin", color: 11}}, 0)
    }
    return elements
  }
  return {pages, draw, pulse}
}

// Glassly paints in array order. Send both layers together so the chat and
// microphone move between stereo planes in the same frame.
export function withCapture(caps: GlassesCapabilities, chat: RenderElement[], popup: RenderElement[]): RenderElement[] {
  const display = caps.display
  const images = popup.filter(el => el.type === "image").length
  const free = (display?.maxTextElements ?? 1) - (popup.length - images)
  if (!display?.canPosition || free < 1 || !chat.length) return popup
  // Keep the most recent lines above the transparent panel. On a see-through
  // display even dim text behind the transcript makes it hard to read.
  const panel = popup.find(el => el.id === "panel")
  if (panel?.type !== "rect") return popup
  const ceiling = panel.box.y
  const rich = display.animation && caps.modelName === "Even Realities G2"
  const row = rich ? 27 : textProfileFor(caps).lineHeightPx ?? 40
  const inset = rich ? 4 : 0
  const top = Math.max(42, row + 4)
  const availableImages = (display.maxImageElements ?? 0) - images
  const head = chat.filter(el => el.id === "frame" || el.id === "agent" || el.id === "icon-chat" || el.id === "status")
  const bubbles = chat.filter(el => el.type === "text" && /^(you|past[0-9]+|m[0-9]+p[0-9]+)$/.test(el.id ?? ""))
  const group: RenderElement[][] = []
  let left = ceiling - top - 6
  let slots = free - head.filter(el => el.type !== "image").length
  // Prioritize the latest answer, then the question that prompted it.
  const candidates = bubbles.reverse()
  const mine = candidates.findIndex(el => el.id === "you")
  if (mine > 1) candidates.splice(1, 0, ...candidates.splice(mine, 1))
  for (const bubble of candidates) {
    if (bubble.type !== "text" || !bubble.id || left < row + inset * 2) break
    const prefix = bubble.id
    const edge = chat.find(el => el.id === prefix + "edge")
    const cost = edge ? 2 : 1
    if (cost > slots) break
    const rows = bubble.text.split("\n").slice(0, Math.floor((left - inset * 2) / row))
    const h = rows.length * row
    const parts: RenderElement[] = []
    if (edge?.type === "rect") parts.push({...edge, box: {...edge.box, h: h + 2 * inset}})
    parts.push({...bubble, text: rows.join("\n"), box: {...bubble.box, h}})
    for (const el of chat) {
      if (el.type !== "image" || !el.id?.startsWith(prefix + "-")) continue
      if (el.box.y < bubble.box.y + h) parts.push(el)
    }
    group.unshift(parts)
    slots -= cost
    left -= h + 2 * inset + 8
  }
  // Selection prioritizes the newest visible reply, but keep the
  // question above its answers when laying the selected bubbles out.
  group.sort((a, b) => chat.findIndex(el => el.id === a[0].id) - chat.findIndex(el => el.id === b[0].id))
  let y = top
  const back = group.flatMap(parts => {
    const first = parts[0]
    if (!("box" in first)) return []
    const dy = y - first.box.y
    y += first.box.h + 8
    return parts.map(el => "box" in el ? {...el, box: {...el.box, y: el.box.y + dy}} : el)
  })
  let used = back.filter(el => el.type === "image").length
  const visible = [...head.filter(el => el.type !== "image" || ++used <= availableImages), ...back]
  let remaining = availableImages
  const dim = visible.filter(el => el.type !== "image" || remaining-- > 0).map(el => {
    if (!display.animation || (el.type !== "text" && el.type !== "rect" && el.type !== "image")) return el
    const color = el.type === "rect" ? 5 : 11
    const plane = display.depth ? {depth: (el.depth ?? 0) - 4} : {}
    return {...el, ...plane, style: {...(el.type !== "image" && el.style), color}}
  })
  return [...dim, ...popup.map(el => ({...el, id: "mic-" + el.id}))]
}
