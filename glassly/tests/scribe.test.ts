import {afterEach, beforeEach, expect, test, vi} from "bun:test"
import type {AudioChunkData, TranscriptionData, VadData, WakeWordData} from "@glassly/miniapp/background"
import {configure} from "../src/background/bridge"
import {BAD_AUDIO, NO_AUDIO, pcm, scribeUrl} from "../src/background/scribe"
import {listen, LISTEN_MS} from "../src/background/voice"

const key = "sk-or-" + "test".repeat(10)
const settings = {url: "https://dot.test/v1", token: "t".repeat(40), phrase: "Hey Mira", localOnly: false,
  scribe: {language: "en-ru" as const, mixed: true}, openRouterKey: key}
const sockets: FakeSocket[] = []
class FakeSocket {
  onmessage?: (e: {data: string}) => void
  onclose?: () => void
  onerror?: () => void
  closed = false
  sent: {message_type: string, audio_base_64: string, commit: boolean}[] = []
  constructor(readonly url: string, readonly options: {headers: Record<string, string>}) {
    sockets.push(this)
  }
  event(message_type: string, text = "") {
    this.onmessage?.({data: JSON.stringify({message_type, text})})
  }
  send(frame: string) { this.sent.push(JSON.parse(frame)) }
  close() { this.closed = true }
}

const socket = globalThis.WebSocket
beforeEach(() => {
  vi.useFakeTimers()
  sockets.length = 0
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket
})
afterEach(() => {
  globalThis.WebSocket = socket
  vi.useRealTimers()
})

function device(phrase = "Hey Glassly") {
  let wake: ((e: WakeWordData) => void) | undefined
  let speech: ((e: TranscriptionData) => void) | undefined
  let audio: ((e: AudioChunkData) => void) | undefined
  let vad: ((e: VadData) => void) | undefined
  const previews: (string | null)[] = []
  const errors: string[] = []
  const questions: string[] = []
  const voice = listen({
    wakeWord: {on(cb) { wake = cb; return () => { wake = undefined } }},
    transcription: {on(cb, options) {
      expect(options?.forceLocal).toBeTrue()
      speech = cb
      return () => { speech = undefined }
    }},
    mic: {
      onAudioChunk(cb) {
        expect(audio).toBeUndefined()
        audio = cb
        return () => { audio = undefined }
      },
      onVoiceActivity(cb) { vad = cb; return () => { vad = undefined } },
    },
  }, {...settings, phrase}, text => previews.push(text), q => questions.push(q), error => errors.push(error))
  return {...voice, previews, errors, questions,
    wake: (timestamp = Date.now()) => wake?.({phrase: "hey glassly", confidence: 1, timestamp}),
    say: (text: string, isFinal = true, isUser = true) => speech?.({text, isFinal, isUser}),
    activity: (status: boolean) => vad?.({status}),
    audio: (value = "a", format = "pcm_s16le") =>
      audio?.({data: btoa(value.repeat(320)), sampleRate: 16000, format}),
    subscribed: () => [!!wake, !!speech, !!audio, !!vad],
  }
}

test("settings validate the selected languages and hold a key only while Scribe is selected", () => {
  const saved = {...settings, enabled: true}
  expect(configure({...settings, openRouterKey: ""}, null, true)).toMatchObject({field: "openRouterKey"})
  expect(configure({...settings, openRouterKey: ""}, saved, true)).toEqual(saved)
  expect(configure({...settings, localOnly: true}, null, true)).toHaveProperty("message")
  expect(configure({...settings, scribe: {language: "ru", mixed: true}}, null, true)).toHaveProperty("message")
  expect(configure({...settings, scribe: {language: "fr" as "en", mixed: false}}, null, true)).toHaveProperty("message")
  expect(configure({...settings, scribe: undefined}, saved, true)).not.toHaveProperty("openRouterKey")
})

test("only bilingual mode requests secondary languages, with mixed speech independently selected", () => {
  for (const language of ["ru", "en", "en-ru"] as const) {
    const url = new URL(scribeUrl({language, mixed: false}))
    expect(url.origin + url.pathname).toBe("wss://openrouter.ai/api/alpha/realtime")
    expect(url.searchParams.get("model")).toBe("elevenlabs/scribe-v3-live")
    expect(url.searchParams.get("language_code")).toBe(language === "ru" ? "ru" : "en")
    expect(url.searchParams.get("secondary_languages")).toBe(language === "en-ru" ? "ru" : null)
    expect(url.searchParams.has("multilang_mode")).toBeFalse()
  }
  expect(scribeUrl(settings.scribe)).toContain("secondary_languages=ru&multilang_mode=true")
})

test("native wake streams PCM in order after the handshake and sends one final bilingual question", () => {
  const d = device()
  expect(d.subscribed()).toEqual([true, false, true, false])
  d.audio()
  d.wake()
  d.wake()
  expect(d.subscribed()).toEqual([true, false, true, false])
  expect(sockets).toBeEmpty()
  for (let i = 0; i < 11; i++) d.audio()
  const [ws] = sockets
  expect(sockets).toHaveLength(1)
  expect(ws.options.headers.Authorization).toBe("Bearer " + key)
  expect(ws.url).not.toContain(key)
  expect(ws.sent).toBeEmpty()
  ws.event("session_started")
  expect(ws.sent).toHaveLength(1)
  expect(ws.sent[0].message_type).toBe("input_audio_chunk")
  for (let i = 0; i < 9; i++) d.audio("b")
  expect(atob(ws.sent[1].audio_base_64)).toBe("a".repeat(320) + "b".repeat(2880))
  ws.event("partial_transcript", "Проверь")
  expect(d.previews).toEqual(["", "Проверь"])
  expect(d.questions).toBeEmpty()
  vi.advanceTimersByTime(1000)
  expect(ws.sent.at(-1)?.commit).toBeTrue()
  const stale = ws.onmessage!
  ws.event("committed_transcript", "Проверь GitHub issues.")
  stale({data: '{"message_type":"committed_transcript","text":"duplicate"}'})
  expect(d.questions).toEqual(["Проверь GitHub issues."])
  expect(d.subscribed()).toEqual([true, false, true, false])
  d.audio("z")
  expect(sockets).toHaveLength(1)
  d.stop()
  expect(d.subscribed().some(Boolean)).toBeFalse()
  expect(ws.closed).toBeTrue()
  expect(vi.getTimerCount()).toBe(0)
})

test("unrelated and unconfirmed speech stays local, including when Glassly corrects a partial", () => {
  const d = device("Hey Mira")
  d.activity(true)
  d.audio("x")
  d.say("Hey Mira", false)
  d.say("Hey mirror!")
  d.activity(true)
  d.audio("x")
  d.say("Hey Mira, order", true, false)
  d.activity(true)
  d.audio("x")
  d.say("Hey Mira", false)
  d.cancel()
  d.say("Hey Mira, order")
  expect(sockets).toBeEmpty()
  d.activity(true)
  d.audio("q")
  d.activity(false)
  d.say("Hey Mira, ask")
  const [ws] = sockets
  ws.event("session_started")
  vi.advanceTimersByTime(1000)
  expect(ws.sent.map(f => atob(f.audio_base_64)).join("")).toBe("q".repeat(320) + "\0".repeat(3200))
  ws.event("committed_transcript", "Hey Mira, сколько времени?")
  expect(d.questions).toEqual(["сколько времени?"])
  expect(ws.closed).toBeTrue()
})

test("custom standalone wake drops wake audio, ignores competing local finals and rearms after Russian cancel", () => {
  const d = device("Привет Мира")
  d.activity(true)
  d.audio("w")
  d.say("Привет, Мира!")
  expect(sockets).toBeEmpty()
  d.audio("q")
  d.say("wrong local transcript")
  const [ws] = sockets
  ws.event("session_started")
  vi.advanceTimersByTime(1000)
  expect(atob(ws.sent[0].audio_base_64)).not.toContain("w")
  ws.event("committed_transcript", "Отмена!")
  expect(d.questions).toBeEmpty()
  expect(d.subscribed()).toEqual([false, true, true, true])
  d.say("Привет Мира")
  d.audio()
  expect(sockets).toHaveLength(2)
  d.stop()
  expect(sockets.every(s => s.closed)).toBeTrue()
  expect(vi.getTimerCount()).toBe(0)
})

test("no raw audio, unsupported codecs, interrupted sessions and timeouts never post a question", () => {
  const d = device()
  d.wake()
  vi.advanceTimersByTime(LISTEN_MS)
  expect(d.errors).toEqual([NO_AUDIO])
  d.wake()
  d.audio("x", "lc3")
  expect(d.errors.at(-1)).toBe(BAD_AUDIO)
  expect(pcm({data: "%%%"})).toBeNull()
  expect(pcm({data: "YQ=="})).toBeNull()
  expect(pcm({data: "YWE=", sampleRate: 48000})).toBeNull()
  expect(sockets).toBeEmpty()
  d.wake()
  d.audio()
  vi.advanceTimersByTime(8100)
  expect(sockets[0].closed).toBeTrue()
  d.wake()
  d.audio()
  sockets[1].event("session_started")
  sockets[1].event("partial_transcript", "discard")
  d.cancel()
  sockets[1].event("committed_transcript", "late")
  d.wake()
  d.audio()
  sockets[2].event("auth_error", key)
  expect(d.errors.join(" ")).not.toContain(key)
  expect(d.errors).toHaveLength(4)
  expect(d.questions).toBeEmpty()
  expect(sockets.every(s => s.closed)).toBeTrue()
  expect(d.subscribed()).toEqual([true, false, true, false])
  d.stop()
  expect(vi.getTimerCount()).toBe(0)
})

test("a delayed local wake cannot upload audio from the next speaker", () => {
  const d = device("Hey Mira")
  d.activity(true)
  d.audio("a")
  d.activity(false)
  d.activity(true)
  d.audio("b")
  d.say("Hey Mira, how late is it?")
  expect(sockets).toBeEmpty()
  expect(d.errors[0]).toContain("wake phrase")
  d.stop()
  expect(vi.getTimerCount()).toBe(0)
})

test("canceling a Scribe partial does not suppress the next custom wake", () => {
  const d = device("Hey Mira")
  d.say("Hey Mira")
  d.audio()
  sockets[0].event("session_started")
  sockets[0].event("partial_transcript", "что")
  d.cancel()
  d.say("Hey Mira")
  d.audio()
  expect(sockets).toHaveLength(2)
  expect(sockets[0].closed).toBeTrue()
  d.stop()
})

test("native wake catches PCM delivered after detection but before the wake callback", () => {
  const d = device()
  d.audio("x")
  const when = Date.now()
  vi.advanceTimersByTime(80)
  d.audio("a")
  expect(sockets).toBeEmpty()
  d.wake(when)
  d.audio("b")
  sockets[0].event("session_started")
  vi.advanceTimersByTime(1000)
  expect(sockets[0].sent.map(f => atob(f.audio_base_64)).join("")).toBe("a".repeat(320) + "b".repeat(320) + "\0".repeat(3200))
  d.stop()
})

test("a late native wake immediately shows Listening and keeps the first sounds through a slow connection", () => {
  const d = device()
  d.audio("x")
  const when = Date.now()
  vi.advanceTimersByTime(10)
  d.audio("a")
  vi.advanceTimersByTime(1500)
  d.audio("b")
  expect(sockets).toBeEmpty()
  expect(d.previews).toBeEmpty()
  d.wake(when)
  expect(d.previews).toEqual([""])
  expect(sockets).toHaveLength(1)
  d.audio("c")
  vi.advanceTimersByTime(3000)
  const [ws] = sockets
  ws.event("session_started")
  vi.advanceTimersByTime(1000)
  expect(ws.sent.map(f => atob(f.audio_base_64)).join("")).toBe(
    "a".repeat(320) + "b".repeat(320) + "c".repeat(320) + "\0".repeat(3200))
  d.stop()
  expect(vi.getTimerCount()).toBe(0)
})

test("cancel discards queued audio and a new native wake only hears its own question", () => {
  const d = device()
  d.wake()
  d.audio("x")
  d.cancel()
  vi.advanceTimersByTime(2500)
  d.audio("y")
  d.wake()
  expect(sockets).toHaveLength(1)
  d.audio("a")
  sockets[0].event("session_started")
  sockets[1].event("session_started")
  vi.advanceTimersByTime(1000)
  expect(sockets[0].sent).toBeEmpty()
  expect(sockets[1].sent.map(f => atob(f.audio_base_64)).join("")).toBe("a".repeat(320) + "\0".repeat(3200))
  d.stop()
})

test("speech from the listening cue survives wake finalization, VAD gaps and a slow socket", () => {
  for (const inline of [false, true]) {
    const d = device("Hey Mira")
    d.activity(true)
    d.audio("w")
    d.say("Hey Mira", false)
    d.activity(false)
    d.audio("a")
    d.activity(true)
    d.audio("b")
    expect(d.previews).toEqual([""])
    expect(sockets).toBeEmpty()
    d.say(inline ? "Hey Mira, first" : "Hey Mira")
    d.audio("c")
    const ws = sockets.pop()!
    ws.event("session_started")
    d.audio("d")
    vi.advanceTimersByTime(1000)
    const expected = [...(inline ? "wabcd" : "abcd")].map(c => c.repeat(320)).join("")
    expect(ws.sent.map(f => atob(f.audio_base_64)).join("")).toBe(expected + "\0".repeat(3200))
    d.stop()
  }
})
