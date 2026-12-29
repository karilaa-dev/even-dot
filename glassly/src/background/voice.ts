import type {MicModule, TranscriptionData, TranscriptionModule, WakeWordModule} from "@glassly/miniapp/background"
import type {Setup} from "../shared/channels"
import {afterPhrase, isNative, words} from "../shared/phrase"
import {BAD_AUDIO, NO_AUDIO, openScribe, pcm, type ScribeSession} from "./scribe"

// Android may spend up to 9s starting local STT after a native detection.
export const LISTEN_MS = 15000
// Match the host's four-second handoff window for delayed wake notifications.
const BUFFER_MS = 4000

interface Speech {
  wakeWord: Pick<WakeWordModule, "on">
  transcription: Pick<TranscriptionModule, "on">
  mic?: Pick<MicModule, "onAudioChunk" | "onVoiceActivity">
}

export function listen(
  speech: Speech,
  settings: Omit<Setup, "token">,
  preview: (text: string | null) => void,
  submit: (question: string) => void,
  report: (message: string) => void = () => {},
) {
  const native = isNative(settings.phrase)
  let offWake: (() => void) | undefined
  let offSpeech: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline = 0
  let armed = false
  let captureId = 0
  let lastWake = 0
  let hasWords = false
  let provisionalWake = false
  let ignoreUntil = 0
  let speaker: string | undefined
  let stopped = false
  let stream: ScribeSession | undefined
  let offAudio: (() => void) | undefined
  let offVad: (() => void) | undefined
  let pending = ""
  let recording = false
  let cue: number | undefined
  let buffered = 0
  const recent: {at: number; bytes: string}[] = []
  let received = false
  let hardStop: ReturnType<typeof setTimeout> | undefined
  let discard: ReturnType<typeof setTimeout> | undefined

  function dropAudio() {
    clearTimeout(discard)
    recent.length = buffered = 0
    cue = undefined
    pending = ""
    recording = false
  }

  function reset() {
    captureId++
    clearTimeout(timer)
    clearTimeout(hardStop)
    stream?.close()
    stream = undefined
    dropAudio()
    received = false
    deadline = 0
    armed = provisionalWake = hasWords = false
    speaker = undefined
    if (native) {
      offSpeech?.()
      offSpeech = undefined
    }
  }

  function stop() {
    if (stopped) return
    stopped = true
    reset()
    offWake?.()
    offSpeech?.()
    offVad?.()
    offAudio?.()
  }

  function dismiss() {
    if (!deadline) return
    reset()
    preview(null)
  }

  function cancel() {
    // The engine can finalize an interim transcript after a tap. Drop the
    // rest of that utterance even if the final contains the wake phrase.
    if (provisionalWake && !native && !stream) ignoreUntil = Date.now() + LISTEN_MS
    dismiss()
  }

  function show(text: string) {
    hasWords = !!text
    clearTimeout(timer)
    deadline = Date.now() + LISTEN_MS
    timer = setTimeout(() => stream && !received ? fail(NO_AUDIO) : cancel(), LISTEN_MS)
    preview(text)
  }

  function fail(message: string) {
    if (stopped) return
    if (deadline) dismiss()
    else reset()
    report(message)
  }

  // Keep one PCM subscription warm. The host may deliver audio and the
  // wake event on different schedules. Never replay pre-detection frames.
  function captureAudio() {
    offAudio = speech.mic?.onAudioChunk(chunk => {
      if (stopped || (!native && !stream && !recording)) return
      const bytes = pcm(chunk)
      if (!bytes) return stream ? fail(BAD_AUDIO) : dropAudio()
      if (stream) {
        received = true
        stream.push(bytes)
      } else if (native) {
        const at = Date.now()
        recent.push({at, bytes})
        buffered += bytes.length
        while (recent.length && (buffered > 32 * BUFFER_MS || recent[0].at < at - BUFFER_MS)) {
          buffered -= recent.shift()!.bytes.length
        }
        clearTimeout(discard)
        discard = setTimeout(dropAudio, BUFFER_MS)
      } else if (pending.length + bytes.length <= 32000 * 12) pending += bytes
      else dropAudio()
    })
  }

  function arm(speakerId?: string, inline = false, detectedAt?: number) {
    if (stopped || armed) return
    armed = true
    speaker = speakerId
    const now = Date.now()
    // Publish the cue in the wake callback, before starting the recognizer
    // or opening a socket. The host (or our PCM buffer) already has audio.
    show("")
    if (!armed) return
    if (settings.scribe) {
      if (!speech.mic || !settings.openRouterKey) return fail(NO_AUDIO)
      if (inline && !pending) return fail("Say the wake phrase, then wait for Listening before asking.")
      const start = detectedAt !== undefined && detectedAt >= now - BUFFER_MS ? detectedAt : now
      const first = native ? recent.filter(frame => frame.at > start).map(frame => frame.bytes).join("") :
        inline ? pending : cue === undefined ? "" : pending.slice(cue)
      dropAudio()
      stream = openScribe(settings.scribe, settings.openRouterKey, (text, final) => {
        hear({text, isFinal: final}, true)
      }, fail)
      hardStop = setTimeout(() => fail("Listening timed out. Try a shorter question."), 60000)
      if (first) {
        received = true
        stream.push(first)
      }
    } else if (native) {
      const id = captureId
      let off: () => void
      try {
        off = subscribe()
      } catch {
        if (id === captureId) fail("Glassly couldn’t start transcription. Try the wake phrase again.")
        return
      }
      // A host may synchronously deliver an already buffered transcript.
      if (id === captureId) offSpeech = off
      else off()
    }
  }

  function hear(data: TranscriptionData, cloud = false) {
    if (stopped) return
    if (deadline && Date.now() >= deadline) {
      cancel()
      if (cloud) return
    }
    if (native && !armed) return
    // A fresh standalone wake is safe even if the canceled dictation
    // never emitted its final. Never submit a canceled inline question.
    if (ignoreUntil && data.isFinal && afterPhrase(data.text, settings.phrase) === "") ignoreUntil = 0
    if (Date.now() < ignoreUntil) {
      if (data.isFinal) ignoreUntil = 0
      return
    }
    // An enrolled voice may replace an anonymous diarization label on the
    // final event. Compare speaker IDs only within the same kind of label.
    const other = speaker && data.speakerId && speaker !== data.speakerId &&
      speaker.startsWith("spk_") === data.speakerId.startsWith("spk_")
    if (data.isUser === false || other) {
      dropAudio()
      dismiss()
      return
    }
    // Local STT owns the custom wake phrase. Only Scribe may submit
    // the question, even if the phone produces a final transcript first.
    if (stream && !cloud) return
    const text = data.text.trim()
    const rest = afterPhrase(text, settings.phrase)
    // A provisional prefix may disappear as recognition improves. It may
    // show a card, but only a real wake or finalized prefix arms capture.
    if (rest === null && !armed) {
      if (data.isFinal) dropAudio()
      dismiss()
      return
    }
    const question = rest ?? text
    provisionalWake = !data.isFinal && rest !== null
    if (!data.isFinal) {
      // The wearer can start the question as soon as the first partial
      // lights up the glasses, even before the wake-only final arrives.
      if (settings.scribe && !armed && cue === undefined) {
        cue = pending.length
        clearTimeout(discard)
        recording = true
      }
      show(question)
      return
    }
    const spoken = words(question).join(" ")
    if (!spoken) {
      if (rest !== null && !armed) arm(data.speakerId)
      return
    }
    if (["cancel", "never mind", "nevermind", "отмена", "отмени", "неважно"].includes(spoken)) {
      dropAudio()
      dismiss()
      return
    }
    if (settings.scribe && !cloud) return arm(data.speakerId, true)
    // Only the question is over. Recreating all of the subscriptions here
    // briefly disables detection and can miss a fast follow-up.
    reset()
    submit(question)
  }

  function subscribe() {
    const id = captureId
    return speech.transcription.on(data => {
      if (!native || id === captureId) hear(data)
    }, {forceLocal: !!settings.scribe || settings.localOnly})
  }

  if (settings.scribe) captureAudio()
  if (native) offWake = speech.wakeWord.on(({timestamp}) => {
    if (stopped) return
    // A second detection while the recognizer is still starting gives the
    // wearer a fresh listening window without interrupting the first words.
    if (armed) {
      if (!hasWords && timestamp > lastWake) {
        lastWake = timestamp
        show("")
      }
      return
    }
    lastWake = timestamp
    arm(undefined, false, timestamp)
  })
  else {
    offSpeech = subscribe()
    // A custom phrase and its question can share an utterance. Keep only
    // that speech interval in memory until the local recognizer confirms
    // the prefix. No speculative network session or idle audio upload.
    if (settings.scribe) offVad = speech.mic?.onVoiceActivity(({status}) => {
      if (stopped || armed || cue !== undefined || Date.now() < ignoreUntil) return
      if (status) {
        if (recording) return
        // A late final for an earlier utterance must never authorize
        // sending the audio of a newer one. Discard ambiguous clips.
        if (pending) return dropAudio()
        recording = true
        discard = setTimeout(dropAudio, 15000)
      } else if (recording) {
        recording = false
        clearTimeout(discard)
        discard = setTimeout(dropAudio, 2500)
      }
    })
  }
  return {stop, cancel}
}
