import {expect, test} from "bun:test"
import {processScene, textProfileFor, type SceneDisplayCapabilities} from "@glassly/miniapp/display"
import {cards, withCapture, type View} from "../src/background/cards"

function g2(cfw: boolean) {
  const display = {
    width: 576, height: 288, canPosition: true, shapes: ["rect"],
    maxTextElements: cfw ? 120 : 6, maxImageElements: cfw ? 120 : 4, intensityLevels: 16,
    partialUpdate: true, depth: cfw, animation: cfw,
  } satisfies SceneDisplayCapabilities
  return {modelName: "Even Realities G2", display}
}

const messages = [
  {index: 0, text: "Two paragraphs.\n\nStill one message."},
  {index: 1, text: Array.from({length: 24}, (_, i) => "Line " + (i + 1)).join("\n")},
  {index: 2, text: "ありがとう。".repeat(48)},
]
const replies: View = {kind: "replies", messages}

for (const cfw of [true, false]) {
  const caps = g2(cfw)
  const profile = textProfileFor(caps)
  test((cfw ? "Glassly CFW" : "stock G2") + " stays within the SDK's frame, text and element budgets", () => {
    const views: View[] = [
      {kind: "notice", text: "No new replies yet."},
      {kind: "listening", text: ""},
      {kind: "transcribing", text: "What is the best time to see the moon? ".repeat(35)},
      {kind: "asking", text: "A question ".repeat(90)},
      {kind: "checking", text: "Looking for new messages…"},
      {kind: "error", text: "Check your connection."}, replies,
    ]
    for (const view of views) {
      const deck = cards(caps, view)
      expect(deck.pages.length).toBeGreaterThan(0)
      for (const [i, page] of deck.pages.entries()) {
        const elements = deck.draw(i, i, 1, {held: view.kind === "replies"})
        expect(elements.filter(el => el.type !== "image").length).toBeLessThanOrEqual(caps.display.maxTextElements)
        expect(elements.filter(el => el.type === "image").length).toBeLessThanOrEqual(caps.display.maxImageElements)
        expect(new Set(elements.map(el => el.id)).size).toBe(elements.length)
        const frame = processScene(elements, caps.display, profile)
        expect(frame.degraded).toBeFalse()
        expect(frame.dropped).toEqual([])
        expect(new TextEncoder().encode(page.text).length).toBeLessThanOrEqual(profile.maxPayloadBytes)
        for (const el of elements) {
          if (!cfw) {
            expect(el.transition).toBeUndefined()
            expect(el.depth).toBeUndefined()
          }
          if (!("box" in el)) continue
          const {x, y, w, h} = el.box
          const offset = Math.abs(el.depth ?? 0)
          expect(x - offset).toBeGreaterThanOrEqual(0)
          expect(y).toBeGreaterThanOrEqual(0)
          expect(x + w + offset).toBeLessThanOrEqual(caps.display.width)
          expect(y + h).toBeLessThanOrEqual(caps.display.height)
        }
      }
    }
  })

  test((cfw ? "Glassly CFW" : "stock G2") + " preserves paragraphs and reading order across automatic pages", () => {
    const deck = cards(caps, replies)
    expect(deck.pages[0].text).toBe(messages[0].text)
    expect(deck.pages[0].sections).toHaveLength(1)
    const second = deck.pages.flatMap(p => p.sections).filter(s => s.message === 1)
    expect(second[0].part).toBe(0)
    expect(second.length).toBeGreaterThan(1)
    expect(second.map(p => p.text).join("\n")).toBe(messages[1].text)
    expect(deck.pages.at(-1)?.sections.at(-1)?.message).toBe(2)
    const text = deck.draw(1).flatMap(el => el.type === "text" ? [el.text] : [])
    expect(text.join(" ")).toContain("Dot")
    expect(text.join(" ")).not.toContain("3 messages")
    expect(text.join(" ")).toContain("2 / " + deck.pages.length)
    expect(text.join(" ")).toContain("Tap to hold")
  })

  test((cfw ? "Glassly CFW" : "stock G2") + " shows three short messages together with distinct boundaries", () => {
    const chat = cards(caps, {kind: "replies", question: "What can I see tonight?",
      messages: ["First", "Second", "Third"].map((text, index) => ({index, text}))})
    expect(chat.pages).toHaveLength(1)
    const elements = chat.draw(0, 0, 1, {follow: "watching"})
    const mine = elements.find(el => el.type === "text" && el.id === "you")
    const blocks = elements.flatMap(el => el.type === "text" && el.id?.startsWith("m") ? [el] : [])
    expect(blocks.map(b => b.text.trim())).toEqual(["First", "Second", "Third"])
    expect(mine?.type === "text" && mine.box.x).toBeGreaterThan(blocks[0].box.x)
    expect(elements.some(el => el.type === "rect" && el.box.h <= 2)).toBeFalse()
    expect(blocks[0].box.y + blocks[0].box.h).toBeLessThan(blocks[1].box.y)
    const borders = elements.filter(el => (el.type === "text" || el.type === "rect") && el.style?.border)
    expect(borders).toHaveLength(5)
    expect(elements.filter(el => el.type === "image").map(el => el.id)).toEqual(["icon-chat", "icon-sent", "icon-watch", "icon-tap"])
    expect(elements.filter(el => el.type !== "image").length).toBeLessThanOrEqual(caps.display.maxTextElements)
    expect(processScene(elements, caps.display, profile).dropped).toEqual([])

    for (const kind of ["listening", "transcribing"] as const) {
      const popup = cards(caps, {kind, text: kind === "listening" ? "" : "Where do I look?"}).draw(0)
      const both = withCapture(caps, elements, popup)
      expect(both.filter(el => el.type !== "image").length).toBeLessThanOrEqual(caps.display.maxTextElements)
      expect(both.filter(el => el.type === "image").length).toBeLessThanOrEqual(caps.display.maxImageElements)
      expect(new Set(both.map(el => el.id)).size).toBe(both.length)
      expect(processScene(both, caps.display, profile).dropped).toEqual([])
      const back = both.find(el => el.type === "text" && el.text.trim() === "Third")
      const front = both.find(el => el.type === "text" && el.text === "Tap to cancel")
      expect(back).toBeDefined()
      expect(front).toBeDefined()
      if (cfw) {
        expect(back?.depth).toBe(-4)
        expect(both.find(el => el.id === "you")?.depth).toBe(back?.depth)
        expect(front?.depth).toBe(kind === "listening" ? 8 : 5)
        expect(both.indexOf(back!)).toBeLessThan(both.indexOf(front!))
        expect(both.find(el => el.id === "you")).toMatchObject({box: mine?.type === "text" && mine.box})
      } else {
        expect(both.every(el => !el.transition && !el.depth)).toBeTrue()
        const panel = both.find(el => el.type === "rect")
        if (back?.type === "text" && panel?.type === "rect") expect(back.box.y + back.box.h).toBeLessThanOrEqual(panel.box.y)
      }
    }
  })
}

test("outgoing and incoming text, borders, accents, emoji and receipt share the reply depth", () => {
  const frame = cards(g2(true), {kind: "replies", question: "Tonight? 🌙", messages: [
    {index: 0, text: "Sky map", runs: [{text: "Sky map", style: "link"}]},
    {index: 1, text: "Look up ⭐"},
  ]}).draw(0)
  const bubbles = frame.filter(el => /^(you|m\d+p\d+|icon-sent)/.test(el.id ?? ""))
  const ids = bubbles.map(el => el.id)
  expect(ids).toContain("youedge")
  expect(ids).toContain("m0p0edge")
  expect(ids).toContain("m0p0r0a0")
  expect(ids).toContain("icon-sent")
  expect(ids.filter(id => id?.includes("emoji"))).toHaveLength(2)
  expect(bubbles.every(el => el.depth === 0)).toBeTrue()
})

test("the listening panel animates forward, expands for live words and recedes while waiting", () => {
  const caps = g2(true)
  const hear = cards(caps, {kind: "listening", text: ""})
  const live = cards(caps, {kind: "transcribing", text: "First ".repeat(100) + "most recent words"})
  const waiting = cards(caps, {kind: "asking", text: "Question"})
  const reading = cards(caps, replies)
  const panels = [hear, live, waiting, reading].map((deck, i) =>
    deck.draw(0).find(el => el.id === ["panel", "panel", "you", "m0p0"][i]))
  expect(panels.map(p => p?.depth)).toEqual([7, 4, 0, 0])
  expect(panels.every(p => p?.transition?.enter?.dy)).toBeTrue()
  expect(hear.draw(0, 1)).not.toEqual(hear.draw(0, 2))
  expect(waiting.draw(0, 1)).not.toEqual(waiting.draw(0, 2))
  expect(reading.pulse).toBeFalse()
  expect(live.pages).toHaveLength(1)
  expect(live.pages[0].text.endsWith("most recent words")).toBeTrue()
  expect(reading.draw(0, 0, -1).find(el => el.id === "m0p0")?.transition?.enter?.dy).toBeLessThan(0)
})

test("text-only devices still get a distinct heading and page for each reply", () => {
  const layout = cards({modelName: "Even Realities G1", display: {canPosition: false}}, replies)
  const first = layout.draw(0)
  expect(first).toHaveLength(1)
  expect(first[0].type === "text" && first[0].text).toContain("3 messages")
  expect(layout.pages.at(-1)?.sections[0].message).toBe(2)
})

for (const rich of [true, false]) {
  const caps = g2(rich)
  const profile = textProfileFor(caps)
  const device = rich ? "Glassly" : "stock"
  const chat = (answer: string, question = "Tonight?") =>
    cards(caps, {kind: "replies", question, messages: [{index: 0, text: answer}]})

  test(device + " receipt sits under the right edge and vanishes for an overlapping answer", () => {
    const items = chat("Yes.").draw(0)
    const bubble = items.find(e => e.id === (rich ? "youedge" : "you"))
    const mark = items.find(e => e.id === "icon-sent")
    if (!bubble || !("box" in bubble) || mark?.type !== "image") throw new Error("No receipt")
    expect(mark.box.y).toBeGreaterThan(bubble.box.y + bubble.box.h)
    expect(mark.box.x + mark.box.w).toBeLessThanOrEqual(bubble.box.x + bubble.box.w)
    expect(mark.box.x).toBeGreaterThan(500)
    const wide = chat("M".repeat(28) + "W\nA second line").draw(0)
    expect(wide.some(e => e.id === "icon-sent")).toBeFalse()
    expect(wide.some(e => e.id === "m0p0")).toBeTrue()
    expect(cards(caps, {kind: "asking", text: "Pending"}).draw(0).some(e => e.id === "icon-sent")).toBeFalse()
  })

  test(device + " renders complete emoji clusters locally, including within links and a dense burst", () => {
    const deck = chat("👩🏾‍💻 ☀️ 🇯🇵 👍🏾 🎉 🌍 😃 ✨ 🌙", "Hello ❤️")
    const cells = []
    for (const [i] of deck.pages.entries()) {
      const frame = deck.draw(i, 0, 1, {follow: "watching"})
      const images = frame.filter(el => el.type === "image")
      expect(images.length).toBeLessThanOrEqual(caps.display.maxImageElements)
      const processed = processScene(frame, caps.display, profile)
      expect(processed.degraded).toBeFalse()
      expect(processed.dropped).toBeEmpty()
      expect(frame.some(el => el.type === "text" && /[\ue000-\uefff]|\p{Extended_Pictographic}/u.test(el.text))).toBeFalse()
      cells.push(...images.filter(el => el.id?.includes("-emoji-")))
    }
    expect(cells).toHaveLength(10)
    expect(cells.every(el => el.type === "image" && el.data.startsWith("iVBOR"))).toBeTrue()
    expect(new Set(cells.map(e => e.data)).size).toBe(10)
    const labeled = cards(caps, {kind: "replies", messages: [{index: 1, text: "Sky 🌌",
      runs: [{text: "Sky 🌌", style: "link", href: "https://example.invalid"}]}]}).draw(0)
    expect(labeled.some(el => el.type === "text" && el.text.trimStart().startsWith("Sky"))).toBeTrue()
    expect(labeled.some(el => el.id?.includes("-emoji-"))).toBeTrue()
    expect(JSON.stringify(labeled)).not.toContain("invalid")
  })

  test(device + " panels, bubbles and frame are outlines even while dictating", () => {
    const frame = chat("Look east 🌙").draw(0)
    const panel = cards(caps, {kind: "transcribing", text: "When?"}).draw(0)
    const combined = withCapture(caps, frame, panel)
    for (const e of [...frame, ...combined]) {
      if (e.type === "rect" && e.box.w > 10 && e.box.h > 10) expect(e.style?.fill).toBeFalse()
    }
    const panelTop = panel.find(el => el.id === "panel")
    if (panelTop?.type !== "rect") throw new Error("Missing panel")
    for (const e of combined) {
      if (e.id?.startsWith("mic-") || e.id === "agent" || e.id === "frame" || !("box" in e)) continue
      expect(e.box.y + e.box.h).toBeLessThanOrEqual(panelTop.box.y)
    }
  })
}

test("devices with no image slots get readable emoji names, including joined and skin-tone sequences", () => {
  const deck = cards({modelName: "Even Realities G1", display: {canPosition: false}},
    {kind: "replies", messages: [{index: 0, text: "👩🏽‍💻 👍🏽 ❤️"}]})
  expect(deck.pages.map(p => p.text).join(" ")).toBe("[woman technologist] [thumbs up] [red heart]")
})

for (const cfw of [true, false]) {
  test("G2 bottom dictation preserves the answer and newest words within display limits, cfw=" + cfw, () => {
    const caps = g2(cfw)
    const frame = cards(caps, {kind: "replies", question: "When?",
      messages: [{index: 0, text: "At sunset."}, {index: 1, text: "Look west."}]}).draw(0)
    const popup = cards(caps, {kind: "transcribing", docked: true, text: "A long question ".repeat(40) + "ends here"}).draw(0)
    const combined = withCapture(caps, frame, popup)
    const panel = combined.find(e => e.id === "mic-panel")
    if (panel?.type !== "rect") throw new Error("Missing mic panel")
    expect(panel.box.y).toBeGreaterThanOrEqual(192)
    expect(combined.some(e => e.type === "text" && e.text.includes("ends here"))).toBeTrue()
    expect(combined.some(e => e.type === "text" && e.text.includes("Look west."))).toBeTrue()
    expect(combined.some(e => e.type === "text" && e.text.includes("Tap to cancel"))).toBeTrue()
    expect(processScene(combined, caps.display, textProfileFor(caps)).dropped).toEqual([])
  })
}

for (const cfw of [true, false]) {
  test("session bubbles preserve both sides and repeated reply indexes, cfw=" + cfw, () => {
    const caps = g2(cfw)
    const history = [{id: 7, question: "First?", messages: [{index: 0, text: "First answer."}]}]
    const current = {question: "Next?", messages: [{index: 0, text: "Next answer."}]}
    const chat = cards(caps, {kind: "replies", history, ...current})
    expect(chat.pages).toHaveLength(1)
    const frame = chat.draw(0)
    const bubbles = frame.flatMap(el => el.type === "text" && /^(t7-)?(you|m0p0)$/.test(el.id ?? "") ? [el] : [])
    expect(bubbles.map(b => b.text.trim())).toEqual(["First?", "First answer.", "Next?", "Next answer."])
    expect(bubbles[0].box.x).toBeGreaterThan(bubbles[1].box.x)
    expect(bubbles[2].box.x).toBeGreaterThan(bubbles[3].box.x)
    expect(new Set(frame.map(e => e.id)).size).toBe(frame.length)
    expect(processScene(frame, caps.display, textProfileFor(caps)).dropped).toBeEmpty()
  })

  test("session pages fill from the newest end and retain every message, cfw=" + cfw, () => {
    const caps = g2(cfw)
    const history = Array.from({length: 8}, (_, id) => ({id, question: "Question " + id, messages: []}))
    const deck = cards(caps, {kind: "asking", history, text: "Question 8"})
    expect(deck.pages.flatMap(p => p.sections.map(s => s.text))).toEqual(
      Array.from({length: 9}, (_, i) => "Question " + i))
    expect(deck.pages.at(-1)?.sections.map(s => s.text)).toEqual(["Question 5", "Question 6", "Question 7", "Question 8"])
    for (const [i] of deck.pages.entries()) {
      const frame = deck.draw(i)
      expect(processScene(frame, caps.display, textProfileFor(caps)).dropped).toBeEmpty()
      expect(frame.some(e => e.id === "icon-sent")).toBeFalse()
    }
  })
}
