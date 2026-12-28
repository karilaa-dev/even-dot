import {afterEach, expect, spyOn, test, vi} from "bun:test"
import {askDot, configure, mergeMessages, parseBatch, verifyBridge, watchActivity, type Batch} from "../src/background/bridge"
import {FOLLOW_MS, followReplies} from "../src/background/followups"
import {CHECK_REPLIES} from "../src/shared/channels"
import {checkCommand, wakePhrase} from "../src/shared/phrase"

const settings = {url: "https://dot.test/v1", token: "test".repeat(10), phrase: "Hey Dot", localOnly: false, enabled: true}
const handle = "a".repeat(64)
const content = (text: string) => ({choices: [{message: {role: "assistant", content: text}}]})
const envelope = (messages: unknown, turn = handle) => ({...content("joined"), even_dot: {turn, messages}})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test("accepts the bridge's two setup URLs and keeps a saved token bound to the same server", () => {
  for (const url of ["https://DOT.TEST", "https://dot.test/v1/", "https://dot.test/v1/chat/completions"]) {
    expect(configure({...settings, url, token: "Bearer " + settings.token}, null, false)).toEqual(settings)
    expect(configure({...settings, url, token: ""}, settings, false)).toEqual(settings)
  }
  for (const url of ["http://dot.test", "https://key@dot.test", "https://dot.test/v1?key=abc", "https://dot.test/#key", "https://dot.test/login"]) {
    expect(configure({...settings, url}, null, true)).toMatchObject({field: "url"})
  }
  expect(configure({...settings, url: "https://new.test", token: ""}, settings, true)).toMatchObject({field: "token"})
  expect(configure({...settings, token: "wrong"}, null, false)).toMatchObject({field: "token"})
  expect(configure({...settings, phrase: "Hey Glassly"}, null, false)).toMatchObject({field: "phrase"})
  expect(configure({...settings, phrase: " ... "}, null, true)).toMatchObject({field: "phrase"})
  expect(configure({...settings, phrase: " Aurora  Dot "}, {...settings, enabled: false}, true))
    .toEqual({...settings, phrase: "Aurora Dot", enabled: false})
})

test("model discovery verifies ChatGPT Dot without posting anything", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({data: [{id: "openclaw", model_spec: {name: "ChatGPT Dot"}}]}))
    .mockResolvedValueOnce(Response.json({data: [{id: "openclaw"}]}))
  expect(await verifyBridge(settings)).toEqual({detected: "", activity: false})
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe("https://dot.test/v1/models")
  expect(fetch.mock.calls[0][1]).toMatchObject({method: "GET", redirect: "error", body: undefined})
  await expect(verifyBridge(settings)).rejects.toThrow("No ChatGPT Dot")
})

test("the paired name drives the automatic wake and check commands with independent overrides", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
    data: [{id: "openclaw", model_spec: {name: "ChatGPT Dot"}}], even_dot: {name: "  Mira  ", activity: true},
  }))
  const {detected, activity} = await verifyBridge(settings)
  expect(activity).toBeTrue()
  expect(detected).toBe("Mira")
  expect(fetch.mock.calls[0][1]?.headers).toMatchObject({"X-Even-Dot-Format": "messages"})
  expect(configure({...settings, name: "  Atlas  ", phrase: ""}, null, false))
    .toMatchObject({name: "Atlas", phrase: ""})
  expect(wakePhrase("", detected)).toBe("Hey Mira")
  expect(wakePhrase("", "Glassly")).toBe("Hey Dot")
  expect(wakePhrase("Hey Glassly", detected)).toBe("Hey Glassly")
  expect(wakePhrase("Computer", detected)).toBe("Computer")
  expect(checkCommand("Check Mira replies.", detected)).toBeTrue()
  expect(checkCommand("check Dot replies", detected)).toBeTrue()
  expect(checkCommand("check Mira replies and send them", detected)).toBeFalse()
  expect(parseBatch({...envelope([{index: 0, text: "Hi"}]), even_dot: {
    turn: handle, name: "Next", messages: [{index: 0, text: "Hi"}],
  }}, false).name).toBe("Next")
})

test("only an advertised and positive activity signal can indicate a response", () => {
  vi.useFakeTimers()
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({responding: "true"}))
    .mockResolvedValueOnce(Response.json({responding: true}))
    .mockResolvedValueOnce(Response.json({responding: true}, {status: 503}))
  const updates: boolean[] = []
  expect(watchActivity(settings, next => updates.push(next))).toBeUndefined()
  vi.advanceTimersByTime(3000)
  expect(fetch).not.toHaveBeenCalled()
  const stop = watchActivity({...settings, activity: true}, next => updates.push(next))
  vi.advanceTimersByTime(899)
  expect(fetch).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(updates).toEqual([false])
  expect(fetch.mock.calls[0][0]).toBe(settings.url + "/activity")
  expect(fetch.mock.calls[0][1]).toMatchObject({headers: {Authorization: "Bearer " + settings.token}, redirect: "error"})
  vi.advanceTimersByTime(1800)
  expect(updates).toEqual([false, true])
  vi.advanceTimersByTime(4500)
  expect(updates).toEqual([false, true, false])
  expect(fetch).toHaveBeenCalledTimes(3)
  stop?.()
})

test("stopping the watcher aborts the read and ignores a late activity response", async () => {
  vi.useFakeTimers()
  let finish!: (response: Response) => void
  const read = new Promise<Response>(resolve => { finish = resolve })
  const fetch = spyOn(globalThis, "fetch").mockReturnValue(read)
  const updates: boolean[] = []
  const stop = watchActivity({...settings, activity: true}, next => updates.push(next))
  vi.advanceTimersByTime(900)
  stop?.()
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBeTrue()
  finish(Response.json({responding: true}))
  await read
  vi.advanceTimersByTime(60000)
  expect(updates).toEqual([])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test("posts exactly one final text, no history, audio or tracking header on a new question", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(envelope([{index: 0, text: "Hi"}])))
  const batch = await askDot(settings, "Hello?")
  expect(batch).toEqual({turn: handle, messages: [{index: 0, text: "Hi"}], notice: ""})
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe(settings.url + "/chat/completions")
  expect(init?.method).toBe("POST")
  expect(init?.headers).toEqual({
    Authorization: "Bearer " + settings.token, Accept: "application/json",
    "Content-Type": "application/json", "X-Even-Dot-Format": "messages", "X-Even-Dot-Delivery": "async",
  })
  expect(JSON.parse(String(init?.body))).toEqual({stream: false, model: "openclaw", messages: [{role: "user", content: "Hello?"}]})
  await expect(askDot(settings, "🎉".repeat(16385))).rejects.toThrow("shorter")
  await expect(askDot(settings, "another question", handle)).rejects.toThrow("Invalid")
  expect(fetch).toHaveBeenCalledTimes(1)
})

test("never retries a failed or ambiguous send and never surfaces server text or credentials", async () => {
  const fetch = spyOn(globalThis, "fetch")
  for (const [status, reason] of [[401, "Access denied"], [409, "busy"], [504, "No reply yet"], [502, "uncertain"]] as const) {
    fetch.mockResolvedValueOnce(new Response(settings.token, {status}))
    await expect(askDot(settings, "Hello")).rejects.toThrow(reason)
  }
  fetch.mockRejectedValueOnce(new Error(settings.token))
  await expect(askDot(settings, "Hello")).rejects.toThrow("Delivery is uncertain")
  fetch.mockResolvedValueOnce(new Response("broken json"))
  await expect(askDot(settings, "Hello")).rejects.toThrow("Delivery is uncertain")
  expect(fetch).toHaveBeenCalledTimes(6)
})

test("keeps paragraphs, identical messages, edits and late arrivals separate from check notices", () => {
  const first = parseBatch(envelope([{index: 0, text: "One\n\nparagraph"}, {index: 1, text: "Two"}]), false)
  const next = parseBatch(envelope([{index: 2, text: "Two"}, {index: 0, text: "Edited\n\nparagraph"}]), true, handle)
  const merged = mergeMessages(first.messages, next)
  expect(merged.map(m => m.text)).toEqual(["Edited\n\nparagraph", "Two", "Two"])
  expect(mergeMessages(merged, next)).toEqual(merged)
  const empty = parseBatch(envelope([]), true, handle)
  expect(empty.notice).toBe("No new Dot replies yet.")
  expect(mergeMessages(merged, empty)).toEqual(merged)
  expect(parseBatch(envelope([], ""), true, handle).turn).toBeNull()
  expect(parseBatch(envelope([{index: 0, text: empty.notice}]), true).notice).toBe("")
})

test("older bridges still support readable replies and manual follow-ups without automatic checks", () => {
  const first = parseBatch(content("First\nline\r\n\r\nSecond"), false)
  expect(first.turn).toBeNull()
  const next = parseBatch(content("Late"), true)
  expect(mergeMessages(first.messages, next)).toEqual([
    {index: 0, text: "First\nline"}, {index: 1, text: "Second"}, {index: 2, text: "Late"},
  ])
  expect(parseBatch(content("No new Dot replies yet."), true).messages).toEqual([])
})

test("rejects ambiguous or mismatched structured responses before displaying them", () => {
  for (const invalid of [null, {}, content("old"), envelope([], "b".repeat(64)), envelope(null),
    envelope([{index: -1, text: "negative"}]), envelope([{index: 1, text: "duplicate"}, {index: 1, text: "other"}])]) {
    expect(() => parseBatch(invalid, true, handle)).toThrow("uncertain")
  }
})

test("an in-flight scoped check can be taken over by a manual check without another request", async () => {
  vi.useFakeTimers()
  let finish!: (response: Response) => void
  const read = new Promise<Response>(resolve => { finish = resolve })
  const fetch = spyOn(globalThis, "fetch").mockReturnValue(read)
  const updates: Batch[] = []
  const stop = followReplies(settings, handle, () => true, batch => updates.push(batch))
  vi.advanceTimersByTime(2000)
  const pending = stop()
  finish(Response.json(envelope([{index: 1, text: "Late"}])))
  const result = await pending
  expect(result?.messages).toEqual([{index: 1, text: "Late"}])
  expect(updates).toEqual([])
  vi.advanceTimersByTime(60000)
  expect(fetch).toHaveBeenCalledTimes(1)
  const init = fetch.mock.calls[0][1]
  expect(init?.headers).toMatchObject({"X-Even-Dot-Turn": handle})
  expect(JSON.parse(String(init?.body)).messages).toEqual([{role: "user", content: CHECK_REPLIES}])
})

test("late messages restart frequent checks within the original ten-minute window", () => {
  vi.useFakeTimers()
  const start = Date.now()
  const replies = [24_000, 83_000, 85_000, 542_000]
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => {
    const now = Date.now() - start
    const arrived = now >= replies[0] ? [{index: 5 - replies.length, text: "Late " + replies.shift()}] : []
    return Response.json(envelope(arrived))
  }, {preconnect: globalThis.fetch.preconnect}))
  const updates: Batch[] = []
  followReplies(settings, handle, () => true, batch => updates.push(batch))
  vi.advanceTimersByTime(24000)
  expect(updates).toHaveLength(1)
  vi.advanceTimersByTime(66000)
  expect(updates).toHaveLength(3)
  vi.advanceTimersByTime(FOLLOW_MS)
  expect(updates).toHaveLength(4)
  expect(fetch.mock.calls.length).toBeLessThan(120)
  expect(fetch.mock.calls.every(([, options]) =>
    new Headers(options?.headers).get("X-Even-Dot-Turn") === handle &&
    JSON.parse(String(options?.body)).messages[0].content === CHECK_REPLIES)).toBeTrue()
  expect(vi.getTimerCount()).toBe(0)
})

test("scoped reply checks survive busy, network failures and pause, then stop on expired handles", () => {
  vi.useFakeTimers()
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("", {status: 409}))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json(envelope([{index: 1, text: "Second"}])))
    .mockResolvedValueOnce(Response.json(envelope([], "")))
  const updates: Batch[] = []
  const status: string[] = []
  const watch = followReplies(settings, handle, () => true, batch => updates.push(batch), s => status.push(s))
  vi.advanceTimersByTime(4200)
  expect(status.at(-1)).toBe("retrying")
  watch.pause()
  vi.advanceTimersByTime(12000)
  expect(fetch).toHaveBeenCalledTimes(2)
  watch.resume()
  vi.advanceTimersByTime(1)
  expect(updates[0].messages[0].text).toEqual("Second")
  vi.advanceTimersByTime(60000)
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(status.at(-1)).toBe("off")
  expect(vi.getTimerCount()).toBe(0)
})

test("access denial or a reply for a different turn ends the watcher", () => {
  vi.useFakeTimers()
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("", {status: 401}))
    .mockResolvedValueOnce(Response.json(envelope([{index: 0, text: "stray"}], "b".repeat(64))))
  const updates: Batch[] = []
  for (let i = 0; i < 2; i++) {
    followReplies(settings, handle, () => true, b => updates.push(b))
    vi.advanceTimersByTime(70000)
  }
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(updates).toBeEmpty()
  expect(vi.getTimerCount()).toBe(0)
})

test("a busy microphone, pause or cleared turn prevents scheduled reads", () => {
  vi.useFakeTimers()
  const fetch = spyOn(globalThis, "fetch")
  const stop = followReplies(settings, handle, () => false, () => { throw new Error("unexpected update") })
  vi.advanceTimersByTime(20000)
  stop()
  vi.advanceTimersByTime(60000)
  expect(fetch).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
