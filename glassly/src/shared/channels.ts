import type {Rpc} from "@glassly/miniapp/background"
import type {TypedUiGlobal} from "@glassly/miniapp/ui"

export const DEFAULT_PHRASE = "Hey Dot"
export const NATIVE_PHRASE = "Hey Glassly"
export const CHECK_REPLIES = "Check Dot replies"

export interface ScribeOptions {
  language: "en" | "ru" | "en-ru"
  mixed: boolean
}

export interface Settings {
  url: string
  name?: string
  phrase: string
  localOnly: boolean
  scribe?: ScribeOptions
}

export interface Setup extends Settings {
  token: string
  openRouterKey?: string
}

export interface SetupError {
  field?: keyof Setup
  message: string
}

export interface Run {
  text: string
  style?: "heading" | "strong" | "em" | "del" | "code" | "link"
  href?: string
  canOpen?: boolean
}

export interface DotMessage {
  index: number
  text: string
  runs?: Run[]
}

export type FollowState = "off" | "watching" | "checking" | "retrying"

export interface Exchange {
  id: number
  question: string
  messages: DotMessage[]
}

export interface State extends Exchange {
  phase: "starting" | "idle" | "listening" | "transcribing" | "asking" | "checking"
  request?: "asking" | "checking"
  queue: {id: number; text: string}[]
  queuePaused: boolean
  settings: Settings | null
  agent: string
  detected: string
  enabled: boolean
  active: boolean
  away: boolean
  hasDisplay: boolean
  nativeAvailable: boolean
  micAllowed: boolean
  saving: boolean
  history: Exchange[]
  live: string
  follow: FollowState
  awaiting: boolean
  responding: boolean
  notice: string
  error: string
}

export interface Channels {
  state: State
  read: Rpc<{}, State>
  connect: Rpc<Setup, SetupError | null>
  send: Rpc<{text: string}, boolean>
  unqueue: {id: number}
  sendNext: {}
  listen: {enabled: boolean}
  cancel: {}
  check: {}
  clear: {}
  show: {id?: number}
  link: {id: number; index: number; part: number}
  forget: {}
}

declare global {
  var glassly: TypedUiGlobal<Channels>
}
