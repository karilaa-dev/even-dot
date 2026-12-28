import type {TranscriptionData, TranscriptionModule, WakeWordModule} from "@glassly/miniapp/background"
import type {Settings} from "../shared/channels"
import {afterPhrase, isNative, words} from "../shared/phrase"

// Android may spend up to 9s starting local STT after a native detection.
export const LISTEN_MS = 15000

interface Speech {
  wakeWord: Pick<WakeWordModule, "on">
  transcription: Pick<TranscriptionModule, "on">
}

export function listen(
  speech: Speech,
  settings: Settings,
  preview: (text: string | null) => void,
  submit: (question: string) => void,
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

  function reset() {
    clearTimeout(timer)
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
  }

  function dismiss() {
    if (!deadline) return
    reset()
    preview(null)
  }

  function cancel() {
    // The engine can finalize an interim transcript after a tap. Drop the
    // rest of that utterance even if the final contains the wake phrase.
    if (partial && !native) ignoreUntil = Date.now() + LISTEN_MS
    dismiss()
  }

  function show(text: string) {
    clearTimeout(timer)
    deadline = Date.now() + LISTEN_MS
    timer = setTimeout(cancel, LISTEN_MS)
    preview(text)
  }

  function arm(speakerId?: string) {
    if (stopped || armed) return
    armed = true
    speaker = speakerId
    show("")
    if (native) offSpeech = subscribe()
  }

  function hear(data: TranscriptionData) {
    if (stopped) return
    if (deadline && Date.now() >= deadline) cancel()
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
      dismiss()
      return
    }
    const text = data.text.trim()
    const rest = afterPhrase(text, settings.phrase)
    // A provisional prefix may disappear as recognition improves. It may
    // show a card, but only a real wake or finalized prefix arms capture.
    if (rest === null && !armed) {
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
    if (spoken === "cancel" || spoken === "never mind" || spoken === "nevermind") {
      dismiss()
      return
    }
    stop()
    submit(question)
  }

  function subscribe() {
    return speech.transcription.on(hear, {forceLocal: settings.localOnly})
  }

  if (native) offWake = speech.wakeWord.on(() => arm())
  else offSpeech = subscribe()
  return {stop, cancel}
}
