import type {AudioChunkData} from "@glassly/miniapp/background"
import type {ScribeOptions} from "../shared/channels"

const MODEL = "elevenlabs/scribe-v3-live"
const ENDPOINT = "openrouter.ai/api/alpha/realtime"
const ACCESS = "Check your OpenRouter key and Global Realtime access."
const CONNECT = "Couldn’t start Scribe. Check Realtime access and language settings."
export const NO_AUDIO = "No mic audio from Glassly. Check microphone access or switch to Glassly transcription."
export const BAD_AUDIO = "Scribe needs 16 kHz PCM. Switch the Glassly microphone to PCM or use Glassly transcription."

// Check the authenticated catalog without opening a billed audio session.
export async function checkScribe(key: string): Promise<string | null> {
  try {
    const result = await fetch("https://" + ENDPOINT + "/models", {
      headers: {Authorization: "Bearer " + key}, redirect: "error", timeoutMs: 8000,
    })
    if (result.status === 401 || result.status === 403) return ACCESS
    if (result.ok && !result.redirected) {
      const catalog = await result.json() as {data: {id: string}[]}
      return catalog.data.some(model => model.id === MODEL) ? null : "Scribe v3 Live is unavailable for this OpenRouter key."
    }
  } catch {
    // Never propagate a response body, URL or exception from an authenticated request.
  }
  return "Couldn’t check OpenRouter. Check your connection and try again."
}

export function scribeUrl({language, mixed}: ScribeOptions) {
  const primary = language === "ru" ? "ru" : "en"
  return "wss://" + ENDPOINT + "?model=" + MODEL +
    "&audio_format=pcm_16000&commit_strategy=vad&vad_silence_threshold_secs=0.8&language_code=" + primary +
    (language === "en-ru" ? "&secondary_languages=ru" + (mixed ? "&multilang_mode=true" : "") : "")
}

// Glassly delivers base64 little-endian mono samples. Never treat LC3 as PCM.
export function pcm(chunk: AudioChunkData): string | null {
  if (chunk.sampleRate !== undefined && chunk.sampleRate !== 16000) return null
  if (chunk.format && !/^(?:pcm|pcm_s16le|pcm_16000|s16le|pcm16)$/i.test(chunk.format)) return null
  if (!chunk.data || chunk.data.length > 96000) return null
  try {
    const bytes = atob(chunk.data)
    return bytes.length && bytes.length % 2 === 0 ? bytes : null
  } catch {
    return null
  }
}

export interface ScribeSession {
  push(bytes: string): void
  close(): void
}

// The native Glassly background WebSocket accepts request headers. No key in
// the URL, UI state, bundle or Dot bridge. Never reconnect and replay audio.
type Socket = new (url: string, options: {headers: Record<string, string>}) => WebSocket

export function openScribe(options: ScribeOptions, key: string, transcript: (text: string, final: boolean) => void,
                           failed: (message: string) => void): ScribeSession {
  let socket: WebSocket | undefined
  let connected = false
  let closed = false
  let queue = ""
  let gap: ReturnType<typeof setTimeout> | undefined
  let handshake: ReturnType<typeof setTimeout> | undefined
  const batch = 3200 // 100 ms at 16 kHz
  function close() {
    if (closed) return
    closed = true
    clearTimeout(handshake)
    clearTimeout(gap)
    queue = ""
    if (socket) {
      socket.onclose = socket.onmessage = socket.onerror = null
      try { socket.close() } catch { /* Already disconnected. */ }
    }
  }

  function fail(message: string) {
    if (closed) return
    close()
    failed(message)
  }

  function flush(commit = false) {
    if (closed || !connected || !socket) return
    try {
      while (!closed && (queue.length >= batch || (commit && queue))) {
        const frame = queue.slice(0, batch)
        queue = queue.slice(frame.length)
        socket.send(JSON.stringify({message_type: "input_audio_chunk", audio_base_64: btoa(frame),
          sample_rate: 16000, commit: commit && !queue}))
      }
    } catch {
      fail("Audio upload failed. Try again.")
    }
  }

  // The glasses can stop delivering chunks as soon as speech stops. In that
  // case Scribe's own VAD never sees the trailing silence needed to commit.
  function scheduleEnd() {
    clearTimeout(gap)
    gap = setTimeout(() => {
      queue += "\0".repeat(batch)
      flush(true)
    }, 950)
  }

  function connect() {
    try {
      socket = new (WebSocket as unknown as Socket)(scribeUrl(options), {headers: {Authorization: "Bearer " + key}})
    } catch {
      fail(CONNECT)
      return
    }
    handshake = setTimeout(() => fail(CONNECT), 8000)
    socket.onerror = socket.onclose = () => fail(connected ? "Scribe disconnected. Try again." : CONNECT)
    socket.onmessage = event => {
      if (closed) return
      let msg
      try { msg = JSON.parse(event.data) } catch { return fail("Invalid response from Scribe.") }
      const type = msg?.message_type
      if (type === "session_started" && !connected) {
        clearTimeout(handshake)
        connected = true
        flush()
        if (!closed) scheduleEnd()
      } else if (type === "partial_transcript" || type === "committed_transcript") {
        if (connected && typeof msg.text === "string" && msg.text.trim()) {
          transcript(msg.text.trim(), type === "committed_transcript")
        }
      } else if (type === "auth_error" || type === "quota_exceeded" || type === "rate_limited") {
        fail("Check your OpenRouter key, credits and rate limits.")
      } else if (msg?.error || msg?.type === "error" || /error|invalid|exceeded|overloaded/.test(type)) {
        fail(connected ? "Scribe couldn’t transcribe this question. Try again." : CONNECT)
      }
    }
  }

  function push(bytes: string) {
    if (closed) return
    if (!socket) connect()
    if (closed) return
    if (queue.length + bytes.length > 32_000 * 20) return fail("Audio queue is full. Please try again.")
    queue += bytes
    if (connected) {
      flush()
      if (!closed) scheduleEnd()
    }
  }
  return {push, close}
}
