import {DEFAULT_PHRASE, NATIVE_PHRASE} from "./channels"

const WORD = /[\p{L}\p{N}\p{M}]+/gu

export function words(phrase: string): string[] {
  return phrase.normalize("NFC").toLowerCase().match(WORD) ?? []
}

export function isNative(phrase: string): boolean {
  return words(phrase).join(" ") === NATIVE_PHRASE.toLowerCase()
}

export function agentName(value: unknown): string {
  if (typeof value !== "string") return ""
  const name = value.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim()
  return name.length <= 40 && !/https?:\/\//i.test(name) ? name : ""
}

export function wakePhrase(phrase: string, agent: string, nativeAvailable = false): string {
  if (phrase.trim()) return phrase.trim()
  if (nativeAvailable) return NATIVE_PHRASE
  const suggested = "Hey " + agent
  // An agent name must never select a detector that the phone lacks.
  return words(agent).length && !isNative(suggested) ? suggested : DEFAULT_PHRASE
}

export function checkCommand(text: string, agent: string) {
  const spoken = words(text).join(" ")
  const name = words(agent).join(" ")
  return spoken === "check dot replies" || (name && spoken === "check " + name + " replies")
}

// Match whole words at the start, tolerating punctuation inserted by STT.
// A null result means unrelated speech. An empty result arms the next utterance.
export function afterPhrase(text: string, phrase: string): string | null {
  const expected = words(phrase)
  if (!expected.length) return null
  const input = text.normalize("NFC")
  const tokens = input.matchAll(WORD)
  let end = 0
  for (const word of expected) {
    const token = tokens.next().value
    if (!token || token[0].toLowerCase() !== word) return null
    end = token.index + token[0].length
  }
  return input.slice(end).replace(/^[\s,.:;!?…–—，。！？、：]+/u, "").trim()
}
