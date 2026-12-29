import {afterEach, beforeEach, expect, test, vi} from "bun:test"
import type {MiniappSession, RenderElement} from "@glassly/miniapp/background"
import {glassesDisplay} from "../src/background/display"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

// Let the SDK's queued Promise-based render run even when the app has no
// other timeout in this slice of virtual time.
function elapse(ms: number) {
  setTimeout(() => {}, 0)
  vi.advanceTimersByTime(ms)
}

function lenses(blocked = false, denyFirstStrip = false) {
  let frame: RenderElement[] = []
  let foreground: ((v: string) => void) | undefined
  let requested = 0, released = 0, main = 0
  let pause!: () => void
  let resume!: () => void
  let disconnect!: () => void
  let swipe!: (event: {kind: string}) => void
  const fake = {
    paused: false,
    visibility: "foreground",
    capabilities: {modelName: "Even Realities G2", display: {
      width: 576, height: 288, canPosition: true, animation: true, depth: true, shapes: ["rect"], maxTextElements: 120,
    }},
    display: {
      render: async (elements: RenderElement[]) => {
        main++
        if (blocked) return {status: "blocked"}
        frame = elements
        return {status: "displayed"}
      },
      requestSurface: async (opts: {edge: string; size: number}) => {
        requested++
        expect(opts.edge).toBe("bottom")
        expect(opts.size).toBeLessThanOrEqual(96)
        if (denyFirstStrip && requested === 1) return {status: "denied"}
        return {status: "granted", surface: {
          state: {visible: true, width: 576, height: opts.size, maxTextElements: 3, maxImageElements: 4},
          onChange() {},
          render: async (elements: RenderElement[]) => { frame = elements },
          release: async () => { released++; frame = [] },
        }}
      },
    },
    onVisibilityChange(fn: typeof foreground) { foreground = fn },
    input: {onSemantic: (_: unknown, fn: typeof swipe) => { swipe = fn }},
    onCapabilitiesChange() {},
    onPause: (fn: typeof pause) => { pause = fn },
    onResume: (fn: typeof resume) => { resume = fn },
    onBeforeDisconnect: (fn: typeof disconnect) => { disconnect = fn },
  }
  const display = glassesDisplay(fake as unknown as MiniappSession, () => "Mira")
  return {
    ...display,
    read: () => frame.flatMap(el => el.type === "text" ? [el.text] : []).join("\n"),
    frame: () => frame,
    visibility: (v: string) => { fake.visibility = v; foreground?.(v) },
    allowMain: () => { blocked = false },
    totals: () => ({requested, released, main}),
    back: () => swipe({kind: "menu_up"}),
    pause: () => { fake.paused = true; pause() },
    resume: () => { fake.paused = false; resume() },
    disconnect,
  }
}

test("phone visibility neither claims the glasses at idle nor closes an active voice popup", () => {
  const lens = lenses()
  lens.visibility("background")
  elapse(500)
  expect(lens.handlesInput()).toBeFalse()
  expect(lens.totals()).toEqual({requested: 0, released: 0, main: 0})
  lens.capture("")
  elapse(500)
  expect(lens.read()).toContain("Listening")
  expect(lens.handlesInput()).toBeTrue()
  lens.visibility("foreground")
  lens.capture("Tell me more")
  elapse(500)
  expect(lens.read()).toContain("Tell me more")
  lens.visibility("background")
  lens.replies({question: "Tell me more", messages: [{index: 0, text: "More information"}]})
  elapse(500)
  lens.visibility("foreground")
  elapse(500)
  expect(lens.read()).toContain("More information")
  expect(lens.totals().requested).toBe(0)
  lens.select()
  elapse(500)
  expect(lens.read()).toBe("")
  expect(lens.handlesInput()).toBeFalse()
  lens.disconnect()
})

test("a voice question shares the glasses with another app and gives the strip back", () => {
  const lens = lenses(true)
  lens.visibility("background")
  elapse(1000)
  expect(lens.totals()).toEqual({requested: 0, released: 0, main: 0})
  lens.capture("Is it clear?")
  elapse(600)
  expect(lens.read()).toContain("Is it clear?")
  expect(lens.frame().find(el => el.id === "message")?.depth).toBeGreaterThan(0)
  expect(lens.handlesInput()).toBeFalse()
  lens.show("asking", "Is it clear?", 0)
  lens.responding(true)
  elapse(400)
  expect(lens.read()).toContain("Responding")
  expect(lens.frame().every(el => el.depth === 0)).toBeTrue()
  lens.replies({messages: [{index: 0, text: "Clear skies. 🌙"}, {index: 1, text: "Look up!"}]})
  elapse(400)
  expect(lens.read()).toContain("Clear skies.")
  expect(lens.frame().every(el => el.depth === 0)).toBeTrue()
  expect(lens.frame().some(el => el.type === "image")).toBeTrue()
  for (const e of lens.frame()) if ("box" in e) expect(e.box.y + e.box.h).toBeLessThanOrEqual(94)
  elapse(4700)
  expect(lens.read()).toContain("Look up!")
  elapse(10000)
  expect(lens.totals()).toEqual({requested: 1, released: 1, main: 1})
  expect(lens.read()).toBe("")
  lens.disconnect()
})

test("blocked main display falls back to a strip, which closes on cancellation", () => {
  const lens = lenses(true)
  lens.capture("")
  elapse(1)
  expect(lens.read()).toContain("Listening")
  lens.cancelCapture()
  elapse(400)
  expect(lens.totals()).toEqual({requested: 1, released: 1, main: 1})
  lens.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

test("the first words get another display attempt if the wake strip was unavailable", () => {
  const lens = lenses(true, true)
  lens.capture("")
  elapse(1)
  expect(lens.totals().requested).toBe(1)
  expect(lens.read()).toBe("")
  lens.capture("Did you hear me?")
  elapse(300)
  expect(lens.read()).toContain("Did you hear me?")
  expect(lens.totals().requested).toBe(2)
  lens.disconnect()
})

test("a relaunch releases the reply strip without opening chat until explicit replay", () => {
  const lens = lenses(true)
  lens.visibility("background")
  const chat = {question: "Tonight?", messages: [{index: 0, text: "Yes"}]}
  lens.replies(chat)
  elapse(500)
  expect(lens.read()).toContain("Yes")
  lens.visibility("foreground")
  elapse(500)
  expect(lens.read()).toContain("Yes")
  lens.dismissPrevious()
  elapse(500)
  expect(lens.read()).toBe("")
  expect(lens.handlesInput()).toBeFalse()
  expect(lens.totals()).toEqual({requested: 1, released: 1, main: 1})
  lens.allowMain()
  lens.replies(chat)
  elapse(500)
  expect(lens.read()).toContain("Tonight?")
  expect(lens.read()).toContain("Yes")
  expect(lens.handlesInput()).toBeTrue()
  expect(lens.totals().released).toBe(1)
  lens.disconnect()
})

const long = {question: "Can you count?", messages: [{index: 0,
  text: "One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight\nNine\nTen\nEleven\nTwelve\nThirteen\nLast"}]}

test("a complete chat plays without swipes, allows a hold and review, then dismisses", () => {
  const lens = lenses()
  lens.replies(long)
  elapse(350)
  expect(lens.read()).toContain("Mira")
  expect(lens.read()).toContain("One")
  expect(lens.read()).toContain("Tap to hold")
  lens.select()
  elapse(60000)
  expect(lens.read()).toContain("One")
  expect(lens.read()).toContain("Tap to resume")
  lens.select()
  elapse(4600)
  expect(lens.read()).toContain("Seven")
  elapse(4600)
  expect(lens.read()).toContain("Last")
  lens.back()
  elapse(100)
  expect(lens.read()).toContain("Seven")
  elapse(60000)
  expect(lens.read()).toBe("")
  lens.disconnect()
})

test("new short messages appear in the open chat and a new page follows without user input", () => {
  const lens = lenses()
  const messages = [{index: 0, text: "First"}]
  lens.replies({messages})
  lens.follow("watching")
  elapse(350)
  expect(lens.read()).toContain("Watching for replies")
  const two = messages.concat({index: 1, text: "Next"})
  lens.replies({messages: two}, 1, true)
  elapse(500)
  expect(lens.read()).toContain("First")
  expect(lens.read()).toContain("Next")
  lens.replies({messages: two.concat({index: 2, text: "Late\nMore\nRows\nThan\nFit"})}, 2, true)
  elapse(5000)
  expect(lens.read()).toContain("Late")
  expect(lens.read()).toContain("Tap to dismiss")
  lens.select()
  elapse(500)
  expect(lens.read()).toBe("")
  lens.disconnect()
})

test("waking after dismissal shows only the mic and cancel leaves the glasses idle", () => {
  const lens = lenses()
  lens.replies({question: "Earlier", messages: [{index: 0, text: "Previous answer"}]})
  elapse(400)
  lens.select()
  elapse(500)
  expect(lens.handlesInput()).toBeFalse()
  lens.capture("")
  elapse(400)
  expect(lens.read()).toContain("Listening")
  expect(lens.handlesInput()).toBeTrue()
  lens.capture("New request")
  elapse(400)
  expect(lens.read()).toContain("New request")
  expect(lens.read()).not.toContain("Previous answer")
  lens.cancelCapture()
  elapse(500)
  expect(lens.frame()).toEqual([])
  expect(lens.handlesInput()).toBeFalse()
  const totals = lens.totals()
  lens.visibility("background")
  lens.visibility("foreground")
  elapse(60000)
  expect(lens.totals()).toEqual(totals)
  lens.disconnect()
})

test("the mic suspends the chat in place and cancel restores the exact held page", () => {
  const lens = lenses()
  lens.replies(long)
  elapse(4800)
  lens.select()
  elapse(500)
  const paused = lens.read()
  expect(paused).toContain("Seven")
  expect(paused).toContain("Tap to resume")
  const previous = lens.frame().find(el => el.id === "m0p1")
  lens.capture("")
  elapse(500)
  expect(lens.read()).toContain("Listening")
  expect(lens.read()).toContain("Seven")
  expect(lens.read()).not.toContain("Tap to resume")
  const background = lens.frame().find(el => el.id === "m0p1")
  expect(background).toMatchObject({depth: -4})
  if (background?.type !== "text" || previous?.type !== "text") throw new Error("Missing chat behind capture")
  expect(background.box.x).toBe(previous.box.x)
  expect(background.box.y).toBe(previous.box.y)
  const mic = lens.frame().find(el => el.id === "mic-panel")
  if (mic?.type !== "rect") throw new Error("Missing microphone panel")
  expect(background.box.y + background.box.h).toBeLessThan(mic.box.y)
  lens.capture("Next question")
  elapse(60000)
  expect(lens.read()).toContain("Next question")
  expect(lens.read()).toContain("Seven")
  lens.cancelCapture()
  elapse(500)
  expect(lens.read()).toEqual(paused)
  lens.disconnect()
})

test("a late, long message opens at its first line and continues automatically", () => {
  const lens = lenses()
  const messages = [{index: 0, text: "Previous"}]
  lens.replies({messages})
  elapse(400)
  lens.replies({messages: [...messages, {index: 1, text: long.messages[0].text}]}, 1, true)
  elapse(400)
  expect(lens.read()).toContain("One")
  expect(lens.read()).not.toContain("Last")
  expect(lens.read()).not.toContain("Previous")
  elapse(4800)
  expect(lens.read()).toContain("Last")
  lens.disconnect()
})

test("manual checks keep the chat visible and show a temporary result", () => {
  const lens = lenses()
  const chat = {question: "Where?", messages: [{index: 0, text: "Look east."}]}
  lens.replies(chat)
  elapse(300)
  lens.check(chat)
  elapse(300)
  expect(lens.read()).toContain("Look east.")
  expect(lens.read()).toContain("Checking replies")
  lens.checked(true)
  elapse(300)
  expect(lens.read()).toContain("No new replies yet")
  expect(lens.read()).toContain("Where?")
  elapse(4100)
  expect(lens.read()).not.toContain("No new replies yet")
  expect(lens.read()).toContain("Look east.")
  lens.disconnect()
})

test("pause clears timed activity, reconnect erases old frames and disconnect stops a pulse", () => {
  const lens = lenses()
  lens.show("listening", "", 0)
  elapse(700)
  expect(lens.read()).toContain("Listening")
  lens.pause()
  elapse(500)
  lens.resume()
  elapse(500)
  expect(lens.read()).toBe("")
  lens.show("asking", "Hello", 0)
  elapse(700)
  expect(lens.read()).toContain("Waiting for reply")
  lens.disconnect()
  expect(vi.getTimerCount()).toBe(0)
})

test("back navigation while awaiting or reading reaches the beginning without replaying history on arrival", () => {
  const lens = lenses()
  const history = Array.from({length: 8}, (_, id) => ({
    id, question: "Ask " + id, messages: [{index: 0, text: "Reply " + id}],
  }))
  lens.show("asking", "Follow-up", 0, history)
  elapse(250)
  expect(lens.read()).toContain("Ask 7")
  expect(lens.read()).toContain("Follow-up")
  expect(lens.read()).not.toContain("Ask 0")
  lens.back()
  elapse(250)
  expect(lens.read()).toContain("Ask 6")
  lens.replies({history, question: "Follow-up", messages: [{index: 0, text: "Latest"}]}, 0, true)
  elapse(250)
  expect(lens.read()).toContain("Ask 7")
  expect(lens.read()).toContain("Latest")
  for (let i = 0; i < 5; i++) lens.back()
  elapse(250)
  expect(lens.read()).toContain("Ask 0")
  lens.disconnect()
})
