import {afterEach, beforeEach, expect, spyOn, test, vi} from "bun:test"
import type {MiniappLaunchSource as Source, MiniappSession, RenderElement, TranscriptionData, WakeWordData} from "@glassly/miniapp/background"
import manifest from "../miniapp.json"
import {startEvenDot} from "../src/background/app"
import type {Connection} from "../src/background/bridge"
import type {Channels, State} from "../src/shared/channels"

const url = "https://dot.test/v1"
const token = "test".repeat(10)
const settings = {url, token, phrase: "", localOnly: false}
const turn = "a".repeat(64)
const models = () => Response.json({
  data: [{id: "openclaw", model_spec: {name: "ChatGPT Dot"}}], even_dot: {name: "Mira", activity: true},
})
const batch = (index: number, text: string, handle = turn) => Response.json({
  choices: [{message: {content: text}}], even_dot: {turn: handle, name: "Mira", messages: [{index, text}]},
})

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// A glasses launch can run without the phone page ever opening.
async function launch({permission = true, background = false, saved, source = "phone", detector = false}: {
  permission?: boolean; background?: boolean; saved?: Connection; source?: Source; detector?: boolean
} = {}) {
  let hear: ((data: TranscriptionData) => void) | undefined
  let wake: ((data: WakeWordData) => void) | undefined
  let wakeSubscriptions = 0
  let subscriptions = 0
  let tap!: () => void
  let ready!: () => Promise<void>
  let relaunch!: (source: Source) => void
  let open!: () => void
  let access!: () => void
  const disconnects: (() => void)[] = []
  const pauses: (() => void)[] = [], resumes: (() => void)[] = []
  const frames: string[] = []
  const opened: string[] = []
  const handlers: Record<string, (data: unknown) => unknown> = {}
  const handle = (key: string, fn: (data: unknown) => unknown) => { handlers[key] = fn }
  const session = {
    launchSource: source,
    visibility: background ? "background" : "foreground",
    paused: false,
    capabilities: {modelName: "Even Realities G2", display: {
      width: 576, height: 288, canPosition: true, shapes: ["rect"], animation: true, depth: true, maxTextElements: 120,
    }},
    display: {
      async render(elements: RenderElement[]) {
        frames.push(elements.flatMap(el => el.type === "text" ? [el.text] : []).join("\n"))
        return {status: "displayed"}
      },
      async requestSurface() { frames.push("requested strip"); return {status: "denied"} },
    },
    input: {onSemantic(kind: string, cb: () => void) { if (kind === "select") tap = cb }},
    wakeWord: {
      isAvailable: detector,
      on(listener: typeof wake) {
        wakeSubscriptions++
        wake = listener
        return () => { wake = undefined }
      },
    },
    transcription: {
      hasPermission: permission,
      on(listener: typeof hear) {
        subscriptions++
        hear = listener
        return () => { hear = undefined }
      },
    },
    secrets: {
      get: async () => saved,
      set: async (_: string, value: Connection) => { saved = structuredClone(value) },
      delete: async () => { saved = undefined },
    },
    permissions: {onUpdate(callback: typeof access) { access = callback }},
    system: {openUrl(target: string) { opened.push(target) }},
    ui: {onOpen(cb: () => void) { open = cb }, handle, on: handle, send() {}},
    onLaunch(cb: typeof relaunch) { relaunch = cb },
    on(_: string, callback: typeof ready) { ready = callback },
    onBeforeDisconnect(cb: () => void) { disconnects.push(cb) },
    onPause(cb: () => void) { pauses.push(cb) },
    onResume(cb: () => void) { resumes.push(cb) },
    onCapabilitiesChange() {},
  }
  startEvenDot(session as unknown as MiniappSession<Channels>)
  await ready()
  if (source === "phone") open()
  flush()
  expect(frames).toEqual([])
  if (source === "phone" && !saved) expect(await handlers.connect(settings)).toBeNull()
  return {
    saved: () => saved, opened, frames, disconnect: () => disconnects.forEach(cb => cb()),
    reopen(source: Source) {
      session.launchSource = source
      relaunch(source)
      if (source === "phone") open()
    },
    subscriptions: () => subscriptions, tap,
    wakeSubscriptions: () => wakeSubscriptions,
    listening: () => ({wake: !!wake, transcribing: !!hear}),
    wake: () => wake?.({phrase: "hey glassly", timestamp: Date.now(), confidence: 0.95}),
    read: () => handlers.read({}) as State,
    say: (text: string, isFinal = true) => hear?.({text, isFinal}),
    send: (text: string) => handlers.send({text}),
    event: (name: keyof Channels, data = {}) => handlers[name](data),
    allow: (grant: boolean) => { session.transcription.hasPermission = grant; access() },
    disconnectGlasses: () => { session.paused = true; pauses.forEach(cb => cb()) },
    reconnectGlasses: () => { session.paused = false; resumes.forEach(cb => cb()) },
  }
}

test("Even Dot stays out of Glassly's standard app slot and retains the phone page", () => {
  // A running standard app is the default Back target even with zero frames.
  expect(manifest).toMatchObject({
    type: "background", alwaysOn: true, startScreen: false,
    entry: {background: "background/index.js", ui: "ui/index.html"},
  })
})

test("phone setup and permission feedback stay on the phone", async () => {
  spyOn(globalThis, "fetch").mockResolvedValueOnce(models())
  const p = await launch({permission: false})
  flush(1000)
  expect(p.read().error).toContain("microphone")
  p.allow(true)
  await p.event("listen", {enabled: false})
  await p.event("listen", {enabled: true})
  expect(p.read().active).toBeTrue()
  flush(10000)
  expect(p.frames).toEqual([])
  p.disconnect()
})

test("automatic wake uses just the detector at idle and shows the mic before words arrive", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(batch(0, "Yes"))
  const p = await launch({detector: true, background: true, saved: {...settings, detected: "Mira", enabled: true}})
  expect(p.listening()).toEqual({wake: true, transcribing: false})
  p.say("Hey Mira, this should stay private")
  expect(p.subscriptions()).toBe(0)
  p.wake()
  expect(p.read()).toMatchObject({phase: "listening", live: ""})
  expect(p.listening()).toEqual({wake: true, transcribing: true})
  flush(1)
  expect(p.frames.at(-1)).toContain("Listening")
  expect(fetch).not.toHaveBeenCalled()
  p.say("Can you hear me?")
  expect(p.listening()).toEqual({wake: true, transcribing: false})
  flush()
  expect(p.read().question).toBe("Can you hear me?")
  p.wake()
  expect(p.wakeSubscriptions()).toBe(1)
  expect(p.subscriptions()).toBe(2)
  p.tap()
  expect(p.listening()).toEqual({wake: true, transcribing: false})
  await p.event("listen", {enabled: false})
  expect(p.listening()).toEqual({wake: false, transcribing: false})
  expect(fetch).toHaveBeenCalledTimes(1)
  p.disconnect()
})

test("an explicit custom phrase stays selected, and losing a selected detector never opens transcription", async () => {
  const custom = await launch({detector: true, saved: {...settings, enabled: true, phrase: "Hey Even"}})
  expect(custom.listening()).toEqual({wake: false, transcribing: true})
  custom.say("Hey Even")
  expect(custom.read().phase).toBe("listening")
  custom.disconnect()
  const unavailable = await launch({saved: {...settings, enabled: true, phrase: "Hey Glassly"}})
  expect(unavailable.listening()).toEqual({wake: false, transcribing: false})
  expect(unavailable.read().error).toContain("unavailable")
  unavailable.disconnect()
})

test.each(["phone", "glasses"] as const)("a %s launch waits silently and rearms after cancel or timeout", async source => {
  const p = await launch({source, saved: {...settings, detected: "Mira", enabled: true}})
  expect(p.read()).toMatchObject({active: true, phase: "idle"})
  p.reopen("glasses")
  expect(p.subscriptions()).toBe(1)
  p.disconnectGlasses()
  p.reconnectGlasses()
  p.reopen(source)
  p.say("Unrelated conversation.")
  flush(60000)
  expect(p.frames).toEqual([])
  p.say("Hey Mira")
  flush(500)
  expect(p.frames.at(-1)).toContain("Listening")
  p.say("What's next", false)
  flush(500)
  p.reopen("glasses")
  flush(500)
  expect(p.frames.at(-1)).toContain("What's next")
  p.say("Cancel")
  flush(500)
  expect(p.frames.at(-1)).toBe("")
  p.say("Hey Mira")
  flush(500)
  expect(p.frames.at(-1)).toContain("Listening")
  flush(16000)
  expect(p.frames.at(-1)).toBe("")
  expect(p.read()).toMatchObject({active: true, phase: "idle"})
  p.disconnect()
})

test("glasses launch respects paused listening, missing permission and incomplete setup", async () => {
  const source = "glasses"
  for (const options of [{}, {saved: {...settings, enabled: false}}, {saved: {...settings, enabled: true}, permission: false}]) {
    const p = await launch({...options, source})
    p.reopen(source)
    p.say("Hey Dot")
    flush(10000)
    expect(p.subscriptions()).toBe(0)
    expect(p.frames).toEqual([])
    p.disconnect()
  }
})

test("selecting Even Dot from the glasses hides the old chat and still receives later replies", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(batch(0, "First"))
    .mockResolvedValueOnce(batch(1, "Second"))
  const p = await launch({source: "glasses", saved: {...settings, enabled: true}})
  p.say("Hey Dot, what is new?")
  flush(500)
  expect(p.frames.at(-1)).toContain("First")
  p.reopen("glasses")
  flush(500)
  expect(p.frames.at(-1)).toBe("")
  expect(p.read().messages[0].text).toBe("First")
  expect(p.read().active).toBeTrue()
  flush(1700)
  expect(p.frames.at(-1)).toContain("Second")
  expect(fetch).toHaveBeenCalledTimes(2)
  p.disconnect()
})

test("voice works while another app is open and reconnect checks for the second message", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(models())
    .mockResolvedValueOnce(batch(0, "First"))
    .mockResolvedValueOnce(batch(1, "Second 👩🏽‍💻"))
  const p = await launch({background: true})
  p.say("Hey Mira, anything new?")
  flush()
  expect(p.read().follow).toBe("watching")
  p.disconnectGlasses()
  vi.advanceTimersByTime(70000)
  expect(fetch).toHaveBeenCalledTimes(2)
  p.reconnectGlasses()
  flush()
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(fetch.mock.calls[2][1]?.headers).toMatchObject({"X-Even-Dot-Turn": turn})
  expect(p.read().messages.map(m => m.text)).toEqual(["First", "Second 👩🏽‍💻"])
  expect(p.read().active).toBeTrue()
  p.event("clear")
  vi.advanceTimersByTime(60000)
  expect(fetch).toHaveBeenCalledTimes(3)
  p.disconnect()
})

function flush(ms = 1) {
  // Run the SDK's queued Promise callbacks even when cancellation cleared
  // the last timer before fake time advances.
  setTimeout(() => {}, 0)
  vi.advanceTimersByTime(ms)
}

test("voice forwards only a final question, the UI gets labels and a tap opens the original link", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(models())
    .mockResolvedValueOnce(batch(0, "Try [the map](https://example.test/sky?q=private)."))
    .mockResolvedValueOnce(batch(1, "Look east."))
  const p = await launch()
  expect(p.read().agent).toBe("Mira")
  p.say("Some background conversation.")
  p.say("Hey Mira")
  p.say("Where should I", false)
  expect(p.read()).toMatchObject({phase: "transcribing", live: "Where should I"})
  expect(fetch).toHaveBeenCalledTimes(1)
  p.say("Where should I look?")
  flush()
  expect(p.read().messages[0].text).toBe("Try the map.")
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).messages).toEqual([{role: "user", content: "Where should I look?"}])
  expect(p.opened).toEqual([])
  const {id} = p.read()
  p.event("link", {id, index: 0, part: 1})
  expect(p.opened).toEqual(["https://example.test/sky?q=private"])
  await p.event("listen", {enabled: false})
  vi.advanceTimersByTime(2000)
  expect(p.read().active).toBeFalse()
  expect(p.read().messages.map(m => m.text)).toEqual(["Try the map.", "Look east."])
  for (const secret of [token, turn, "example.test", "private"]) expect(JSON.stringify(p.read())).not.toContain(secret)
  p.event("clear")
  p.event("link", {id, index: 0, part: 1})
  expect(p.opened).toHaveLength(1)
  expect(p.saved()?.enabled).toBeFalse()
  await p.event("forget")
  expect(p.saved()).toBeUndefined()
  p.disconnect()
})

test("a new typed question keeps late replies in the correct exchange, even with no mic permission", async () => {
  let finish!: (value: Response) => void
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(models())
    .mockResolvedValueOnce(batch(0, "First"))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(batch(0, "Second", "b".repeat(64)))
  const p = await launch({permission: false})
  expect(p.read()).toMatchObject({micAllowed: false, active: false})
  expect(p.send("Question one")).toBeTrue()
  flush()
  vi.advanceTimersByTime(2100)
  expect(p.send("Question two")).toBeTrue()
  expect(p.send("Another")).toBeTrue()
  expect(p.read().queue[0].text).toBe("Another")
  p.event("unqueue", {id: p.read().queue[0].id})
  expect(p.read().queue).toBeEmpty()
  expect(fetch).toHaveBeenCalledTimes(3)
  finish(batch(1, "Late"))
  flush()
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(p.read().history[0].messages.map(m => m.text)).toEqual(["First", "Late"])
  expect(p.read().messages.map(m => m.text)).toEqual(["Second"])
  p.allow(true)
  expect(p.read().active).toBeTrue()
  p.say("Hey Mira")
  p.allow(false)
  p.say("This must be ignored.")
  expect(p.read()).toMatchObject({phase: "idle", active: false})
  p.disconnect()
  vi.advanceTimersByTime(60000)
  expect(fetch).toHaveBeenCalledTimes(4)
})

test("OpenRouter catalog access is verified before saving and never forwarded to Dot or phone state", async () => {
  const key = "sk-or-" + "example".repeat(6)
  const scribe = {language: "en-ru", mixed: true} as const
  const input = {...settings, token: "", openRouterKey: key, scribe}
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(key, {status: 403}))
    .mockResolvedValueOnce(Response.json({data: [{id: "other"}]}))
    .mockResolvedValueOnce(Response.json({data: [{id: "elevenlabs/scribe-v3-live"}]}))
    .mockResolvedValueOnce(models())
    .mockResolvedValueOnce(models())
    .mockResolvedValueOnce(models())
  const p = await launch({saved: {...settings, enabled: true}})
  const failure = await p.event("connect", input)
  expect(failure).toMatchObject({field: "openRouterKey"})
  expect(JSON.stringify(failure)).not.toContain(key)
  expect(await p.event("connect", input)).toMatchObject({field: "openRouterKey"})
  expect(p.saved()).not.toHaveProperty("scribe")
  expect(p.read().active).toBeTrue()
  expect(await p.event("connect", input)).toBeNull()
  expect(p.saved()?.openRouterKey).toBe(key)
  expect(p.read().settings?.scribe).toEqual(scribe)
  expect(JSON.stringify(p.read())).not.toContain(key)
  const russian = {language: "ru", mixed: false} as const
  expect(await p.event("connect", {...input, openRouterKey: "", scribe: russian})).toBeNull()
  expect(p.saved()?.openRouterKey).toBe(key)
  await p.event("listen", {enabled: false})
  p.disconnect()
  const restarted = await launch({saved: p.saved()})
  expect(restarted.read().settings?.scribe).toEqual(russian)
  expect(restarted.read().enabled).toBeFalse()
  expect(JSON.stringify(restarted.read())).not.toContain(key)
  expect(await restarted.event("connect", settings)).toBeNull()
  expect(restarted.saved()).not.toHaveProperty("openRouterKey")
  restarted.disconnect()
  expect(fetch).toHaveBeenCalledTimes(6)
  for (const [i, [target, options]] of fetch.mock.calls.entries()) {
    const catalog = i < 3
    expect(target).toBe(catalog ? "https://openrouter.ai/api/alpha/realtime/models" : url + "/models")
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer " + (catalog ? key : token))
    expect(options?.body).toBeUndefined()
    expect(options?.redirect).toBe("error")
  }
})

test("voice and text follow-ups queue in order during a reply and the mic stays ready", async () => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(models()).mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise).mockResolvedValueOnce(batch(0, "Three", "c".repeat(64)))
  const p = await launch()
  p.say("Hey Mira, first")
  p.say("Hey Mira, second", false)
  expect(p.read()).toMatchObject({request: "asking", phase: "transcribing", live: "second", question: "first"})
  p.say("Hey Mira, second")
  expect(p.send("third")).toBeTrue()
  expect(p.read().queue.map(item => item.text)).toEqual(["second", "third"])
  expect(p.read()).toMatchObject({active: true, phase: "asking", question: "first"})
  expect(fetch).toHaveBeenCalledTimes(2)
  flush(260)
  expect(p.frames.at(-1)).toContain("Queued")
  for (const text of ["first", "second", "third"]) expect(p.frames.at(-1)).toContain(text)
  first.resolve(batch(0, "One"))
  flush()
  expect(p.read()).toMatchObject({phase: "asking", question: "second"})
  expect(p.read().queue.map(item => item.text)).toEqual(["third"])
  p.say("Hey Mira")
  second.resolve(batch(0, "Two", "b".repeat(64)))
  flush()
  expect(p.read()).toMatchObject({phase: "listening", question: "second"})
  expect(fetch).toHaveBeenCalledTimes(3)
  p.event("cancel")
  flush()
  expect(p.read().history.map(h => [h.question, h.messages[0].text])).toEqual([["first", "One"], ["second", "Two"]])
  expect(p.read()).toMatchObject({phase: "idle", question: "third", active: true, queue: []})
  expect(fetch.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)).messages[0].content))
    .toEqual(["first", "second", "third"])
  p.disconnect()
})

test("a failed POST holds queued messages without replaying it and closing drops unsent work", async () => {
  const second = Promise.withResolvers<Response>()
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(models())
    .mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(second.promise)
  const p = await launch()
  p.send("first")
  p.send("second")
  p.send("third")
  flush()
  expect(p.read().queuePaused).toBeTrue()
  expect(fetch).toHaveBeenCalledTimes(2)
  p.event("sendNext")
  expect(p.read().question).toBe("second")
  p.disconnect()
  second.resolve(batch(0, "OK"))
  flush()
  expect(fetch).toHaveBeenCalledTimes(3)
})

test("the next POST reaches an async bridge before either answer and a tap cancels only dictation", async () => {
  const next = "b".repeat(64)
  const ack = (handle: string, delivery: string) => Response.json({
    choices: [{message: {content: "Sent."}}], even_dot: {name: "Mira", turn: handle, delivery, messages: []},
  })
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(models()).mockResolvedValueOnce(ack(turn, "accepted"))
    .mockResolvedValueOnce(ack(next, "continued"))
    .mockResolvedValueOnce(batch(0, "First answer", next))
    .mockResolvedValueOnce(batch(1, "Second answer", next))
  const p = await launch()
  p.say("Hey Mira, one")
  flush()
  expect(p.read()).toMatchObject({awaiting: true, phase: "idle", active: true, messages: []})
  p.say("Hey Mira, two")
  flush(200)
  expect(p.frames.at(-1)).toContain("one")
  expect(p.frames.at(-1)).toContain("two")
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(fetch.mock.calls[2][1]?.headers).toMatchObject({"X-Even-Dot-After": turn, "X-Even-Dot-Delivery": "async"})
  expect(p.read()).toMatchObject({awaiting: true, question: "two", messages: [], queue: []})
  p.say("Hey Mira")
  p.say("Third question", false)
  flush(750)
  expect(p.frames.at(-1)).toContain("First answer")
  expect(p.frames.at(-1)).toContain("Third question")
  expect(p.read()).toMatchObject({phase: "transcribing", live: "Third question"})
  p.say("Third question continues", false)
  flush(2100)
  expect(p.frames.at(-1)).toContain("Second answer")
  expect(p.frames.at(-1)).toContain("Third question continues")
  p.tap()
  flush(400)
  expect(p.read()).toMatchObject({phase: "idle", active: true, awaiting: false})
  expect(p.frames.at(-1)).toContain("Second answer")
  expect(p.frames.at(-1)).not.toContain("Third question")
  expect(p.frames.at(-1)).toContain("one")
  expect(p.frames.at(-1)).toContain("two")
  expect(p.read().history[0].question).toBe("one")
  expect(p.read().messages.map(m => m.text)).toEqual(["First answer", "Second answer"])
  expect(fetch).toHaveBeenCalledTimes(5)
  p.disconnect()
})

test("a continued chat edits earlier bubbles without duplicating them or ending a pending answer", async () => {
  const next = "c".repeat(64)
  const ack = (handle: string, delivery: string) => Response.json({
    choices: [{message: {content: "Sent."}}], even_dot: {turn: handle, delivery, messages: []},
  })
  spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(models()).mockResolvedValueOnce(ack(turn, "accepted"))
    .mockResolvedValueOnce(batch(0, "Original"))
    .mockResolvedValueOnce(ack(next, "continued"))
    .mockResolvedValueOnce(batch(0, "Updated", next))
    .mockResolvedValueOnce(Response.json({responding: true}))
    .mockResolvedValueOnce(batch(1, "New answer", next))
  const p = await launch()
  p.send("first")
  flush(700)
  expect(p.read().messages[0].text).toBe("Original")
  p.send("second")
  flush(1100)
  expect(p.read().history[0].messages[0].text).toBe("Updated")
  expect(p.read()).toMatchObject({messages: [], awaiting: true, responding: true})
  flush(1550)
  expect(p.read().messages.map(m => m.text)).toEqual(["New answer"])
  expect(p.read().awaiting).toBeFalse()
  p.disconnect()
})

test("full session survives the old turn and text limits, and clearing starts a clean chat", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(models())
  for (let i = 0; i < 10; i++) fetch.mockResolvedValueOnce(batch(0, "Answer " + i))
  const p = await launch()
  for (let i = 0; i < 9; i++) {
    const text = "Message " + i + (i < 7 ? " repeat".repeat(540) : "")
    expect(p.send(text)).toBeTrue()
    flush(200)
    expect(JSON.parse(String(fetch.mock.calls[i + 1][1]?.body)).messages).toEqual([{role: "user", content: text}])
  }
  expect(p.read().history).toHaveLength(8)
  expect(p.read().history[0].question).toStartWith("Message 0")
  expect(p.frames.at(-1)).toContain("Message 7")
  expect(p.frames.at(-1)).toContain("Answer 7")
  expect(p.frames.at(-1)).toContain("Message 8")
  expect(p.frames.at(-1)).toContain("Answer 8")
  p.event("clear")
  expect(p.read().history).toBeEmpty()
  p.send("New session")
  flush(200)
  expect(p.frames.at(-1)).toContain("New session")
  expect(p.frames.at(-1)).not.toContain("Message 8")
  p.disconnect()
})
