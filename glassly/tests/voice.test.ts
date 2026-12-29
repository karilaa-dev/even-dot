import {afterEach, beforeEach, expect, test, vi} from "bun:test"
import type {TranscriptionData, WakeWordData} from "@glassly/miniapp/background"
import {afterPhrase, isNative} from "../src/shared/phrase"
import {listen, LISTEN_MS} from "../src/background/voice"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function mic(phrase = "Hey Dot", localOnly = false) {
  let onSpeech: ((event: TranscriptionData) => void) | undefined
  let onWake: ((event: WakeWordData) => void) | undefined
  const previews: (string | null)[] = []
  const questions: string[] = []
  const routes: boolean[] = []
  const voice = listen({
    transcription: {
      on(handler, options) {
        expect(onSpeech).toBeUndefined()
        routes.push(!!options?.forceLocal)
        onSpeech = handler
        return () => { onSpeech = undefined }
      },
    },
    wakeWord: {
      on(handler) {
        onWake = handler
        return () => { onWake = undefined }
      },
    },
  }, {url: "https://dot.test/v1", phrase, localOnly}, text => previews.push(text), text => questions.push(text))
  return {
    ...voice, previews, questions, routes,
    handler: () => onSpeech,
    say: (text: string, details: Partial<TranscriptionData> = {}) => onSpeech?.({text, isFinal: true, ...details}),
    interim: (text: string) => onSpeech?.({text, isFinal: false}),
    wake: () => onWake?.({phrase: "hey glassly", confidence: 0.92, timestamp: Date.now()}),
    subscriptions: () => [!!onWake, !!onSpeech],
  }
}

test("a wake phrase must be a complete prefix and preserves the original question", () => {
  expect(afterPhrase(" HEY, DOT!    Café at 7?", "Hey Dot")).toBe("Café at 7?")
  expect(afterPhrase("Oh hey dot, stop", "Hey Dot")).toBeNull()
  expect(afterPhrase("Hey Dottie, stop", "Hey Dot")).toBeNull()
  expect(afterPhrase("heydot stop", "Hey Dot")).toBeNull()
  expect(afterPhrase("ÉCHO… Quel temps ?", "e\u0301cho")).toBe("Quel temps ?")
  expect(afterPhrase("Привет, Дот!", "привет дот")).toBe("")
  expect(afterPhrase("你好，几点了？", "你好")).toBe("几点了？")
  expect(isNative("Hey, Glassly!")).toBeTrue()
})

test("custom recognition ignores ambient speech, shows only the question and submits the final once", () => {
  const m = mic()
  expect(m.subscriptions()).toEqual([false, true])
  expect(m.routes).toEqual([false])
  m.interim("An unrelated conversation")
  m.say("I said Hey Dot yesterday")
  m.say("Hey Dot send something", {isUser: false})
  expect(m.previews).toEqual([])
  m.interim("Hey Dot")
  m.interim("Hey Dot what time")
  expect(m.previews).toEqual(["", "what time"])
  expect(m.questions).toEqual([])
  m.say("Hey, Dot. What time is it?", {isUser: true})
  m.say("again")
  expect(m.questions).toEqual(["What time is it?"])
  expect(m.subscriptions()).toEqual([false, true])
  m.say("Hey Dot again")
  expect(m.questions).toEqual(["What time is it?", "again"])
  expect(m.routes).toEqual([false])
  m.stop()
  expect(m.subscriptions()).toEqual([false, false])
  expect(vi.getTimerCount()).toBe(0)
})

test("a corrected interim cannot arm an unrelated final or the next utterance", () => {
  const m = mic()
  m.interim("Hey Dot what's")
  m.interim("Hey dog what's that")
  m.say("Hey dog what's that?")
  m.say("This is private.")
  expect(m.previews).toEqual(["what's", null])
  expect(m.questions).toEqual([])
  m.stop()
})

test("a finalized standalone phrase opens a bounded follow-up for the same speaker", () => {
  const m = mic("Atlas", true)
  expect(m.routes).toEqual([true])
  m.say("ATLAS.", {speakerId: "1"})
  vi.advanceTimersByTime(LISTEN_MS - 1)
  m.say("private", {speakerId: "2"})
  m.say("another sentence")
  expect(m.questions).toEqual([])
  m.say("Atlas!")
  vi.advanceTimersByTime(LISTEN_MS)
  m.say("too late")
  expect(m.questions).toEqual([])
  m.say("Atlas", {speakerId: "1"})
  m.interim("What time")
  m.say("What time?", {isUser: true, speakerId: "spk_me"})
  expect(m.questions).toEqual(["What time?"])
  expect(m.previews).toEqual(["", null, "", null, "", "What time"])
})

test("tap, spoken cancel, and stopping suppress pending finals", () => {
  const m = mic()
  m.interim("Hey Dot set an alarm")
  m.cancel()
  m.interim("Hey Dot set an alarm for")
  m.say("Hey Dot set an alarm for seven")
  m.say("Hey Dot")
  m.say("Never mind!")
  m.say("Hey Dot, cancel")
  m.say("Hey Dot")
  m.stop()
  m.stop()
  m.say("A late question")
  expect(m.questions).toEqual([])
  expect(m.subscriptions()).toEqual([false, false])
  expect(vi.getTimerCount()).toBe(0)
})

test("native wake subscribes only after detection, waits for local STT and releases it on silence", () => {
  const m = mic("Hey Glassly", true)
  expect(m.subscriptions()).toEqual([true, false])
  m.say("no wake")
  m.wake()
  m.wake()
  expect(m.subscriptions()).toEqual([true, true])
  expect(m.routes).toEqual([true])
  vi.advanceTimersByTime(12000)
  expect(m.subscriptions()).toEqual([true, true])
  vi.advanceTimersByTime(LISTEN_MS - 12000)
  expect(m.subscriptions()).toEqual([true, false])
  m.wake()
  m.interim("Why is")
  m.say("Why is the sky blue?")
  expect(m.previews).toEqual(["", null, "", "Why is"])
  expect(m.questions).toEqual(["Why is the sky blue?"])
  expect(m.subscriptions()).toEqual([true, false])
  m.stop()
  expect(m.subscriptions()).toEqual([false, false])
})

test("retrying a quiet native wake extends the window and stale callbacks cannot end a new question", () => {
  const m = mic("Hey Glassly")
  m.wake()
  const stale = m.handler()!
  m.cancel()
  vi.advanceTimersByTime(2500)
  m.wake()
  stale({text: "stale", isFinal: true})
  vi.advanceTimersByTime(LISTEN_MS - 100)
  m.wake()
  vi.advanceTimersByTime(500)
  expect(m.routes).toEqual([false, false])
  m.say("A new question")
  expect(m.questions).toEqual(["A new question"])
  expect(m.subscriptions()).toEqual([true, false])
  m.stop()
  expect(vi.getTimerCount()).toBe(0)
})

test("Listening precedes the native subscription even if it immediately returns buffered speech", () => {
  let wake!: (data: WakeWordData) => void
  const events: (string | null)[] = []
  const voice = listen({
    wakeWord: {on(cb) { wake = cb; return () => events.push("off") }},
    transcription: {on(cb) {
      events.push("subscribe")
      cb({text: "First words", isFinal: true})
      return () => events.push("unsubscribe")
    }},
  }, {phrase: "Hey Glassly", localOnly: false, url: "https://dot.test/v1"},
  text => events.push(text), text => events.push(text))
  expect(events).toBeEmpty()
  wake({timestamp: Date.now(), confidence: 0.95, phrase: "hey glassly"})
  expect(events).toEqual(["", "subscribe", "First words", "unsubscribe"])
  voice.stop()
  expect(events.at(-1)).toBe("off")
  expect(vi.getTimerCount()).toBe(0)
})

test("a failed transcription start reports the failure and leaves the next wake usable", () => {
  let wake!: (data: WakeWordData) => void
  let tries = 0
  const errors: string[] = []
  const questions: string[] = []
  const voice = listen({
    wakeWord: {on(cb) { wake = cb; return () => {} }},
    transcription: {on(cb) {
      if (++tries === 1) throw new Error("internal host error")
      cb({text: "Try again", isFinal: true})
      return () => {}
    }},
  }, {phrase: "Hey Glassly", localOnly: true, url: "https://dot.test/v1"},
  () => {}, text => questions.push(text), message => errors.push(message))
  wake({timestamp: Date.now(), confidence: 1, phrase: "hey glassly"})
  expect(errors).toHaveLength(1)
  expect(errors[0]).toContain("transcription")
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(2500)
  wake({timestamp: Date.now(), confidence: 1, phrase: "hey glassly"})
  expect(questions).toEqual(["Try again"])
  voice.stop()
})

test("an explicit standalone wake works even if the canceled question never finalized", () => {
  const m = mic()
  m.say("Hey Dot")
  m.interim("don't send this")
  m.cancel()
  m.say("Hey Dot")
  m.say("Try this instead")
  expect(m.questions).toEqual(["Try this instead"])
})

test("canceling dictation after a confirmed wake allows a new inline request immediately", () => {
  const m = mic()
  m.say("Hey Dot")
  m.interim("discard this")
  m.cancel()
  m.say("Hey Dot, new question")
  expect(m.questions).toEqual(["new question"])
})
