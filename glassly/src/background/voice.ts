import type {MicModule, TranscriptionData, TranscriptionModule, WakeWordModule} from "@glassly/miniapp/background"
import type {Setup} from "../shared/channels"
import {afterPhrase, isNative, words} from "../shared/phrase"
import {BAD_AUDIO, NO_AUDIO, openScribe, pcm, type ScribeSession} from "./scribe"

// Android may spend up to 9s starting local STT after a native detection.
export const LISTEN_MS = 15000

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
  let partial = false
  let ignoreUntil = 0
  let speaker: string | undefined
  let stopped = false
  let stream: ScribeSession | undefined
  let offAudio: (() => void) | undefined
  let offVad: (() => void) | undefined
  let pending = ""
  let recording = false
  let received = false
  let hardStop: ReturnType<typeof setTimeout> | undefined
  let discard: ReturnType<typeof setTimeout> | undefined

  function dropAudio() {
    clearTimeout(discard)
    offAudio?.()
    offAudio = undefined
    pending = ""
    recording = false
  }

  function reset() {
    clearTimeout(timer)
    clearTimeout(hardStop)
    stream?.close()
    stream = undefined
    dropAudio()
    received = false
    deadline = 0
    armed = partial = false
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
  }

  function dismiss() {
    if (!deadline) return
    reset()
    preview(null)
  }

  function cancel() {
    // The engine can finalize an interim transcript after a tap. Drop the
    // rest of that utterance even if the final contains the wake phrase.
    if (partial && !native && !stream) ignoreUntil = Date.now() + LISTEN_MS
    dismiss()
  }

  function show(text: string) {
    clearTimeout(timer)
    deadline = Date.now() + LISTEN_MS
    timer = setTimeout(() => stream && !received ? fail(NO_AUDIO) : cancel(), LISTEN_MS)
    preview(text)
  }

  function fail(message: string) {
    if (stopped) return
    dismiss()
    report(message)
  }

  function captureAudio() {
    if (offAudio || !speech.mic) return
    offAudio = speech.mic.onAudioChunk(chunk => {
      if (stopped || (!stream && !recording)) return
      const bytes = pcm(chunk)
      if (!bytes) return stream ? fail(BAD_AUDIO) : dropAudio()
      if (stream) {
        received = true
        stream.push(bytes)
      } else if (pending.length + bytes.length <= 32000 * 12) pending += bytes
      else dropAudio()
    })
  }

  function arm(speakerId?: string, inline = false) {
    if (stopped || armed) return
    armed = true
    speaker = speakerId
    show("")
    if (settings.scribe) {
      if (!speech.mic || !settings.openRouterKey) return fail(NO_AUDIO)
      if (inline && !pending) return fail("Say the wake phrase, then wait for Listening before asking.")
      clearTimeout(discard)
      recording = false
      stream = openScribe(settings.scribe, settings.openRouterKey, (text, final) => {
        hear({text, isFinal: final}, true)
      }, fail)
      hardStop = setTimeout(() => fail("Listening timed out. Try a shorter question."), 60000)
      if (inline) {
        offAudio?.()
        offAudio = undefined
        received = true
        stream.push(pending)
      } else captureAudio()
      pending = ""
    } else if (native) offSpeech = subscribe()
  }

  function hear(data: TranscriptionData, cloud = false) {
    if (stopped) return
    if (deadline && Date.now() >= deadline) {
      cancel()
      if (cloud) return
    }
    if (native && !armed) return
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
    partial = !data.isFinal
    if (partial) {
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
    stop()
    submit(question)
  }

  function subscribe() {
    return speech.transcription.on(data => hear(data), {forceLocal: !!settings.scribe || settings.localOnly})
  }

  if (native) offWake = speech.wakeWord.on(() => arm())
  else {
    offSpeech = subscribe()
    // A custom phrase and its question can share an utterance. Keep only
    // that speech interval in memory until the local recognizer confirms
    // the prefix. No speculative network session or idle audio upload.
    if (settings.scribe) offVad = speech.mic?.onVoiceActivity(({status}) => {
      if (stopped || armed || Date.now() < ignoreUntil) return
      if (status) {
        if (recording) return
        // A late final for an earlier utterance must never authorize
        // sending the audio of a newer one. Discard ambiguous clips.
        if (pending) return dropAudio()
        recording = true
        discard = setTimeout(dropAudio, 15000)
        captureAudio()
      } else if (recording) {
        offAudio?.()
        offAudio = undefined
        recording = false
        clearTimeout(discard)
        discard = setTimeout(dropAudio, 2500)
      }
    })
  }
  return {stop, cancel}
}
