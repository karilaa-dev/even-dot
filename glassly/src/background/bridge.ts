import type {DotMessage, Setup, SetupError} from "../shared/channels"
import {agentName, isNative, words} from "../shared/phrase"
import {formatMessage} from "./format"

const MODEL = "openclaw"
const URL_HELP = "Use your private HTTPS bridge address, such as https://dot.example.com/v1."
const TOKEN_HELP = "Paste the bridge connection token (32–128 letters, digits, - or _)."

export interface Connection extends Setup {
  enabled: boolean
  detected?: string
  activity?: boolean
}

function apiRoot(value: string): string | null {
  const raw = value.trim()
  if (!/^https:\/\/[^/]/i.test(raw) || /[\s\\@?#]/.test(raw)) return null
  try {
    const url = new URL(raw)
    if (!url.hostname || url.username || url.password) return null
    if (!/^\/(?:v1(?:\/chat\/completions)?\/?)?$/.test(url.pathname)) return null
    return url.origin + "/v1"
  } catch {
    return null
  }
}

export function configure(input: Setup, saved: Connection | null, nativeAvailable: boolean): Connection | SetupError {
  if (!input || typeof input.url !== "string") return {field: "url", message: URL_HELP}
  const url = apiRoot(input.url)
  if (!url) return {field: "url", message: URL_HELP}
  if (typeof input.token !== "string") return {field: "token", message: TOKEN_HELP}
  let token = input.token.trim().replace(/^Bearer\s+/i, "")
  if (!token && saved) {
    if (url !== saved.url) return {field: "token", message: "Enter the token for the new bridge address."}
    token = saved.token
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return {field: "token", message: TOKEN_HELP}
  const name = agentName(input.name)
  if (input.name && !name && String(input.name).trim()) {
    return {field: "name", message: "Use a name up to 40 characters, or leave it blank."}
  }
  const phrase = typeof input.phrase === "string" ? input.phrase.trim().replace(/\s+/g, " ") : ""
  if (typeof input.phrase !== "string" || phrase.length > 48 || (phrase && !words(phrase).length)) {
    return {field: "phrase", message: "Use a word or short phrase of up to 48 characters."}
  }
  if (isNative(phrase) && !nativeAvailable) {
    return {field: "phrase", message: "This phone has no Hey Glassly detector. Choose a different phrase."}
  }
  if (typeof input.localOnly !== "boolean") return {message: "Choose a transcription setting."}
  const next: Connection = {url, ...(name && {name}), phrase, localOnly: input.localOnly, token, enabled: saved?.enabled ?? true}
  if (input.scribe !== undefined) {
    const {language, mixed} = input.scribe ?? {}
    if (input.localOnly || !["en", "ru", "en-ru"].includes(language) || typeof mixed !== "boolean" ||
        (mixed && language !== "en-ru")) return {message: "Choose English, Russian or both for OpenRouter."}
    const key = (typeof input.openRouterKey === "string" ? input.openRouterKey.trim() : "") || saved?.openRouterKey
    if (!key || !/^sk-or-[a-zA-Z0-9_-]{16,256}$/.test(key)) {
      return {field: "openRouterKey", message: "Enter an OpenRouter API key starting with sk-or-."}
    }
    next.scribe = {language, mixed}
    next.openRouterKey = key
  }
  return next
}

export class BridgeError extends Error {
  constructor(message: string, readonly transient = false) { super(message) }
}

export function errorMessage(error: unknown): string {
  return error instanceof BridgeError ? error.message : "Could not access secure storage. Update Glassly and try again."
}

const UNCERTAIN = "Delivery is uncertain. Check ChatGPT before repeating your question."
const UNREACHABLE = "Can’t reach the bridge. Check the address, private network and HTTPS certificate."

export function isCheck(text: string) {
  return /^[.?!]*\s*check dot replies\s*[.?!]*$/i.test(text.trim())
}

async function request(connection: Connection, question?: string, turn?: string, after?: string) {
  const verify = question === undefined
  const headers: Record<string, string> = {
    Authorization: "Bearer " + connection.token,
    Accept: "application/json",
    "X-Even-Dot-Format": "messages",
  }
  if (!verify) {
    headers["Content-Type"] = "application/json"
    if (turn) headers["X-Even-Dot-Turn"] = turn
    if (!isCheck(question)) {
      // Older bridges ignore these headers and return the first answer.
      headers["X-Even-Dot-Delivery"] = "async"
      if (after) headers["X-Even-Dot-After"] = after
    }
  }

  // The bridge waits up to 45 seconds for an answer. Never replay a POST,
  // including after a transport failure or an unreadable response.
  try {
    const response = await fetch(connection.url + (verify ? "/models" : "/chat/completions"), {
      method: verify ? "GET" : "POST",
      headers,
      redirect: "error",
      timeoutMs: verify ? 12000 : isCheck(question) ? 15000 : 60000,
      body: verify ? undefined : JSON.stringify({
        model: MODEL, stream: false, messages: [{role: "user", content: question}],
      }),
    })
    if (response.redirected) throw new BridgeError(verify ? "Use the final bridge URL without redirects." : UNCERTAIN)
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new BridgeError("Access denied. Check the bridge token and sign-in.")
      }
      if (verify) throw new BridgeError("Could not verify ChatGPT Dot. Check the bridge URL.")
      if (isCheck(question)) throw new BridgeError("Couldn’t check replies. Try again in a moment.",
        [408, 409, 429].includes(response.status) || response.status >= 500)
      switch (response.status) {
        case 409: throw new BridgeError("Dot is busy. This question wasn’t sent. Wait a minute.")
        case 504: throw new BridgeError("No reply yet. Check Dot replies before asking again.")
        case 400:
        case 413: throw new BridgeError("The bridge rejected the question. Try a shorter one.")
        default: throw new BridgeError(UNCERTAIN)
      }
    }
    return await response.json()
  } catch (error) {
    if (error instanceof BridgeError) throw error
    throw new BridgeError(verify ? UNREACHABLE : UNCERTAIN, true)
  }
}

export async function verifyBridge(connection: Connection) {
  const result = await request(connection) as {
    data?: {id?: string; model_spec?: {name?: string}}[]
    even_dot?: {name?: string; activity?: boolean}
  }
  if (!Array.isArray(result?.data) ||
      !result.data.some(model => model?.id === MODEL && model.model_spec?.name === "ChatGPT Dot")) {
    throw new BridgeError("No ChatGPT Dot found at this address. Check your even-dot bridge.")
  }
  return {detected: agentName(result.even_dot?.name), activity: result.even_dot?.activity === true}
}

// Only a bridge that advertised activity can turn "Waiting" into
// "Responding". This reads an in-memory flag on the bridge, never Dot.
export function watchActivity(connection: Connection, update: (responding: boolean) => void) {
  // Activity is optional and must never prevent submission on an older host.
  if (!connection.activity || typeof AbortController === "undefined") return
  const controller = new AbortController()
  let timer = setTimeout(check, 900)
  async function check() {
    try {
      const response = await fetch(connection.url + "/activity", {
        headers: {Authorization: "Bearer " + connection.token},
        signal: controller.signal, timeoutMs: 3000, redirect: "error",
      })
      if (!response.ok || response.redirected) throw new Error()
      const data = await response.json() as {responding?: boolean}
      if (controller.signal.aborted) return
      update(data?.responding === true)
      timer = setTimeout(check, 1800)
    } catch {
      if (!controller.signal.aborted) update(false)
    }
  }
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}

export interface Batch {
  turn: string | null
  delivery?: "accepted" | "continued"
  name?: string
  messages: DotMessage[]
  notice: string
}

const NO_NEW = "No new Dot replies yet."
const EXPIRED = "No recent Dot question to check."
const TURN = /^[a-f0-9]{64}$/

export function parseBatch(raw: unknown, checking: boolean, expected?: string): Batch {
  const result = raw as {
    choices?: {message?: {content?: unknown}}[]
    even_dot?: {turn: string; messages: DotMessage[]; name?: string; delivery?: string}
  }
  const text = result?.choices?.[0]?.message?.content
  if (typeof text !== "string" || !text.trim()) throw new BridgeError(UNCERTAIN)
  const batch = result.even_dot
  if (batch === undefined && !expected) {
    // A pre-messages bridge only has the blank lines used by its text API.
    const notice = checking && (text === EXPIRED || text === NO_NEW) ? text : ""
    const messages = notice ? [] : text.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).map((text, index) => formatMessage(index, text))
    return {turn: null, messages, notice}
  }
  if (!batch || typeof batch.turn !== "string" || !Array.isArray(batch.messages)) throw new BridgeError(UNCERTAIN)
  if (checking && !batch.turn && !batch.messages.length) return {turn: null, messages: [], notice: EXPIRED}
  if (!TURN.test(batch.turn) || (expected && expected !== batch.turn)) throw new BridgeError(UNCERTAIN)
  const name = agentName(batch.name)
  if (!checking && !batch.messages.length) {
    if (batch.delivery === "accepted" || batch.delivery === "continued") {
      return {turn: batch.turn, delivery: batch.delivery, name, messages: [], notice: ""}
    }
    throw new BridgeError(UNCERTAIN)
  }
  const seen = new Set<number>()
  const messages = batch.messages.map(item => {
    if (!Number.isInteger(item?.index) || item.index < 0 || item.index >= 128 || seen.has(item.index) ||
        typeof item.text !== "string" || !item.text.trim()) throw new BridgeError(UNCERTAIN)
    seen.add(item.index)
    return formatMessage(item.index, item.text)
  })
  return {turn: batch.turn, ...(name && {name}), messages, notice: messages.length ? "" : NO_NEW}
}

export function mergeMessages(current: DotMessage[], batch: Batch): DotMessage[] {
  if (!batch.turn) {
    const start = (current.at(-1)?.index ?? -1) + 1
    return current.concat(batch.messages.map((message, index) => ({...message, index: start + index})))
  }
  const byIndex = new Map(current.map(message => [message.index, message]))
  for (const message of batch.messages) byIndex.set(message.index, message)
  return Array.from(byIndex.values()).sort((a, b) => a.index - b.index)
}

export async function askDot(connection: Connection, question: string, turn?: string, after?: string): Promise<Batch> {
  if (!question.trim() || new TextEncoder().encode(question).length > 65536) {
    throw new BridgeError("Ask a shorter, non-empty question.")
  }
  const checking = isCheck(question)
  if ((turn && (!checking || !TURN.test(turn))) || (after && (checking || !TURN.test(after)))) throw new BridgeError("Invalid reply check.")
  try {
    return parseBatch(await request(connection, question, turn, after), checking, turn)
  } catch (error) {
    if (checking && error instanceof BridgeError && error.message === UNCERTAIN) {
      throw new BridgeError("Couldn’t read Dot’s replies. Check ChatGPT.", error.transient)
    }
    throw error
  }
}
