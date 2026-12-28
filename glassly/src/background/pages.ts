import {normalizeDisplayText, TextMeasurer, TextWrapper} from "@glassly/miniapp/display"
import type {DotMessage, Run} from "../shared/channels"
import {imageCount, lensText} from "./icons"

interface Accent {
  style: Run["style"]
  text: string
  x: number
  width: number
}

export interface Section {
  message: number
  part: number
  text: string
  rows: {text: string; accents: Accent[]}[]
}

export interface Page {
  sections: Section[]
  text: string
}

interface Layout {
  measure: TextMeasurer
  width: number
  height: number
  firstHeight?: number
  row: number
  gap: number
  bytes: number
  maxSections: number
  images: number
  firstImages?: number
}

// The lenses have no browser, fonts or inline styling engine. Mark links
// even on stock glasses and record the exact pixel runs for richer displays.
function lines(message: DotMessage, layout: Layout) {
  const {measure, width} = layout
  const fragments = (message.runs ?? [{text: message.text}]).map(({text, style}) => ({
    style, text: lensText(style === "link" ? "[" + text + "]" : style === "heading" ? text.toUpperCase() : text,
      layout.images > 0),
  }))
  const text = fragments.map(f => f.text).join("").split(/\r?\n(?:[ \t]*\r?\n)+/)
    .map(p => normalizeDisplayText(p)).join("\n\n")
  let cursor = 0
  const spans: {start: number; end: number; style: Run["style"]}[] = []
  for (const fragment of fragments) {
    const words = normalizeDisplayText(fragment.text)
    if (!words) continue
    const start = text.indexOf(words, cursor)
    if (start < 0) continue
    cursor = start + words.length
    if (fragment.style) spans.push({start, end: cursor, style: fragment.style})
  }

  const {lineMetrics} = new TextWrapper(measure).wrap(text, {
    maxWidthPx: width, maxLines: Infinity, maxBytes: Infinity, breakMode: "word",
  })
  cursor = 0
  let first = 0
  // Stock G2 has only four bitmap slots. Keep each row independently
  // drawable, even if one message consists entirely of emoji.
  const cap = Math.max(1, layout.firstImages ?? layout.images)
  const rows = lineMetrics.flatMap(line => {
    if (imageCount(line.text) <= cap) return [line]
    const split = []
    let n = 0
    let start = 0
    for (const cell of line.text.matchAll(/[\ue000-\uefff]/g)) {
      if (n++ < cap) continue
      split.push(line.text.slice(start, cell.index))
      start = cell.index
      n = 1
    }
    split.push(line.text.slice(start))
    return split.map((text, i) => ({text, bytes: measure.getByteSize(text),
      endsWithHyphen: i === split.length - 1 && line.endsWithHyphen}))
  })
  return rows.map(line => {
    const body = line.endsWithHyphen ? line.text.slice(0, -1) : line.text
    const start = Math.max(cursor, text.indexOf(body, cursor))
    const end = start + body.length
    cursor = end
    const accents: Accent[] = []
    while (first < spans.length && spans[first].end <= start) first++
    for (let i = first; i < spans.length && spans[i].start < end; i++) {
      const span = spans[i]
      const from = Math.max(0, span.start - start)
      const ink = body.slice(from, span.end - start)
      if (ink) accents.push({
        style: span.style, text: ink, x: measure.measureText(body.slice(0, from)), width: measure.measureText(ink),
      })
    }
    return {text: line.text, bytes: line.bytes + imageCount(line.text), accents}
  })
}

// Keep short messages together. A long message can span several screens,
// and the next message shares the final screen when there is space.
export function paginate(messages: DotMessage[], layout: Layout, tail = false): Page[] {
  const pages: Page[] = []
  let space = 0
  let remaining = layout.bytes
  let slots = 0
  for (const message of messages) {
    const rows = lines(message, layout)
    if (tail) rows.reverse()
    let part = 0
    for (let i = 0; i < rows.length;) {
      const section: Section = {message: message.index, part, text: "", rows: []}
      const limit = pages.length ? layout.height : layout.firstHeight ?? layout.height
      const limitImages = pages.length ? layout.images : layout.firstImages ?? layout.images
      let bytes = 0, images = 0
      while (i < rows.length) {
        const line = rows[i]
        if (section.rows.length && (layout.row * (section.rows.length + 1) > limit ||
            bytes + line.bytes + 1 > layout.bytes || images + imageCount(line.text) > limitImages)) break
        i++
        if (!section.rows.length && !line.text.trim()) continue
        section.rows.push(line)
        images += imageCount(line.text)
        bytes += line.bytes + 1
      }
      while (section.rows.length && !section.rows.at(-1)?.text.trim()) section.rows.pop()
      if (!section.rows.length) continue
      if (tail) section.rows.reverse()
      section.text = section.rows.map(row => row.text).join("\n")
      const height = section.rows.length * layout.row
      let page = pages.at(-1)
      if (!page || part > 0 || page.sections.length >= layout.maxSections ||
          height + layout.gap > space || bytes + 1 > remaining || images > slots) {
        page = {sections: [], text: ""}
        pages.push(page)
        space = limit
        remaining = layout.bytes
        slots = limitImages
      } else space -= layout.gap
      page.sections.push(section)
      page.text += (page.text ? "\n\n" : "") + section.text
      space -= height
      remaining -= bytes + 1
      slots -= images
      part++
      if (tail) break
    }
  }
  return pages.length ? pages : [{sections: [], text: ""}]
}

export function readingTime(page: Page) {
  // Around 180 words per minute, with extra time for dense scripts.
  const length = page.text.replace(/[\u3000-\u9fff\uac00-\ud7af]/gu, "xxx").length
  return Math.min(20000, Math.max(4200, 1400 + 56 * length))
}
