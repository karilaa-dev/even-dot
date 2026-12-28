import type {MiniappSession} from "@glassly/miniapp/background"
import {CHECK_REPLIES, type Channels, type DotMessage, type Exchange, type FollowState, type State} from "../shared/channels"
import {agentName, checkCommand, isNative, wakePhrase} from "../shared/phrase"
import {askDot, BridgeError, configure, errorMessage, isCheck, mergeMessages, verifyBridge, watchActivity, type Batch, type Connection} from "./bridge"
import {glassesDisplay} from "./display"
import {FOLLOW_MS, followReplies} from "./followups"
import {listen} from "./voice"
import {checkScribe} from "./scribe"

const SECRET = "bridge"

export function startEvenDot(session: MiniappSession<Channels>) {
  let connection: Connection | null = null
  const agent = () => connection?.name || connection?.detected || "Dot"
  const phrase = () => wakePhrase(connection?.phrase ?? "", agent())
  const display = glassesDisplay(session, agent)
  let voice: ReturnType<typeof listen> | undefined
  let following: ReturnType<typeof followReplies> | undefined
  let stopActivity: ReturnType<typeof watchActivity>
  let responding = false
  let follow: FollowState = "off"
  let phase: State["phase"] = "starting"
  let saving = false
  let closed = false
  let live = ""
  let question = ""
  let id = 0
  let history: Exchange[] = []
  let turn: string | undefined
  let watchUntil = 0
  let messages: DotMessage[] = []
  let notice = ""
  let error = ""
  let voiceError = ""
  let lastVoiceAt = 0
  let lastVoice = ""
  let unread: number | undefined

  function visible({index, text, runs}: DotMessage): DotMessage {
    return {index, text, runs: runs?.map(({text, style, href}) => ({text, style, canOpen: !!href}))}
  }

  // Never serialize a saved token, link destination or turn handle onto the phone UI channel.
  function state(): State {
    const settings = connection && {
      url: connection.url, name: connection.name, phrase: connection.phrase, localOnly: connection.localOnly,
      scribe: connection.scribe,
    }
    return {
      phase, settings, agent: agent(), detected: connection?.detected ?? "", enabled: !!connection?.enabled, active: !!voice, saving,
      live, id, question, follow, responding, notice, error: error || voiceError,
      messages: messages.map(visible),
      history: history.map(item => ({...item, messages: item.messages.map(visible)})),
      nativeAvailable: session.wakeWord.isAvailable, micAllowed: session.transcription.hasPermission,
      away: session.paused, hasDisplay: !!session.capabilities?.display,
    }
  }

  const publish = () => session.ui.send("state", state())
  const busy = () => phase === "starting" || phase === "asking" || phase === "checking" || saving
  const capturing = () => phase === "listening" || phase === "transcribing"

  function stopVoice() {
    voice?.stop()
    voice = undefined
    voiceError = live = ""
    if (capturing()) phase = "idle"
  }

  function preview(text: string | null) {
    live = text ?? ""
    if (text === null) {
      phase = "idle"
      if (unread !== undefined) display.replies({question, messages}, unread)
      else display.cancelCapture()
      unread = undefined
    } else {
      voiceError = ""
      phase = text ? "transcribing" : "listening"
      display.capture(text)
    }
    publish()
  }

  function startVoice() {
    if (!connection?.enabled || session.paused || closed || voice || busy()) return
    voiceError = ""
    if (!session.transcription.hasPermission) {
      voiceError = "Allow microphone access for Even Dot in Glassly."
      return
    }
    if (isNative(phrase()) && !session.wakeWord.isAvailable) {
      voiceError = "Hey Glassly is unavailable on this phone. Choose a different wake phrase."
      return
    }
    const {url, localOnly, scribe, openRouterKey} = connection
    voice = listen(session, {url, phrase: phrase(), localOnly, scribe, openRouterKey}, preview, text => {
      stopVoice()
      // Suppress a repeated final that arrives just after a fast answer.
      if (text === lastVoice && Date.now() - lastVoiceAt < 2500) {
        display.cancelCapture()
        startVoice()
        publish()
        return
      }
      lastVoiceAt = Date.now()
      lastVoice = text
      void ask(checkCommand(text, agent()) ? CHECK_REPLIES : text)
    }, message => {
      voiceError = message
      display.show("error", message, 6500)
      publish()
    })
  }

  function stopFollowing() {
    const pending = following?.()
    following = undefined
    follow = "off"
    display.follow(follow)
    return pending
  }

  function endActivity() {
    stopActivity?.()
    stopActivity = undefined
    responding = false
    display.responding(false)
  }

  function receive(batch: Batch, automatic: boolean) {
    if (batch.turn) turn = batch.turn
    if (connection && batch.name && !automatic) connection.detected = batch.name
    const prior = new Set(messages.map(message => message.index))
    messages = mergeMessages(messages, batch)
    notice = batch.notice.replace("Dot", () => agent())
    const first = (batch.messages.find(message => !prior.has(message.index)) ?? batch.messages[0])?.index
    if (first !== undefined) {
      if (capturing() || session.paused) unread ??= first
      else display.replies({question, messages}, first, automatic)
    } else if (!automatic) {
      if (messages.length) display.checked(!!batch.turn)
      else display.show("notice", notice, 5500)
    }
  }

  function watchTurn() {
    if (!connection || !turn || closed || Date.now() >= watchUntil) return
    following = followReplies(connection, turn,
      () => phase === "idle" && !saving && !session.paused,
      update => {
        receive(update, true)
        publish()
      },
      status => {
        if (follow === status) return
        follow = status
        display.follow(status)
        publish()
      }, watchUntil)
    if (session.paused) following.pause()
  }

  async function ask(text: string) {
    if (!connection || busy()) return
    stopVoice()
    const watching = follow !== "off"
    const pending = stopFollowing()
    const previousId = id
    const check = isCheck(text)
    phase = check ? "checking" : "asking"
    notice = error = ""
    unread = undefined
    if (!check) {
      // The chat window keeps a short, in-memory transcript. Only the latest
      // question goes over the wire or participates in reply checks.
      if (messages.length) {
        history.push({id, question, messages})
        while (history.length > 5 || history.reduce((n, h) =>
          n + h.question.length + h.messages.reduce((total, m) => total + m.text.length, 0), 0) > 24000) history.shift()
      }
      id++
      turn = undefined
      watchUntil = 0
      question = text
      messages = []
    }
    publish()
    try {
      if (check && messages.length) display.check({question, messages})
      else display.show(phase, check ? "Looking for new messages…" : text, 0, history.at(-1)?.messages)
      const inFlight = pending && await pending
      if (closed) return
      // A scoped read that began just before a new question may already
      // have marked a message seen. Keep it with the previous answer.
      if (!check && inFlight?.messages.length) {
        const previous = history.find(item => item.id === previousId)
        if (previous) {
          previous.messages = mergeMessages(previous.messages, inFlight)
          publish()
        }
      }
      if (!check && !session.paused) {
        stopActivity = watchActivity(connection, next => {
          if (responding === next) return
          responding = next
          display.responding(next)
          publish()
        })
      }
      const batch = check && inFlight ? inFlight : await askDot(connection, text, check ? turn : undefined)
      if (closed) return
      if (batch.turn && batch.turn !== turn) watchUntil = Date.now() + FOLLOW_MS
      receive(batch, false)
      if (batch.turn) watchTurn()
      else if (check) watchUntil = 0
    } catch (reason) {
      error = errorMessage(reason).replace("Dot", () => agent())
      display.show("error", error)
      if (check && watching && reason instanceof BridgeError && reason.transient) watchTurn()
    } finally {
      endActivity()
      phase = "idle"
      if (!closed) {
        startVoice()
        publish()
      }
    }
  }

  function clearTurn() {
    stopFollowing()
    question = live = notice = error = lastVoice = ""
    messages = []
    history = []
    id++
    turn = unread = undefined
    watchUntil = 0
    display.clear()
  }

  // Serialize credential writes and suspend speech while verifying a change.
  async function save(next: Connection | null, verify: boolean) {
    saving = true
    const micOnly = next && !verify
    if (!micOnly) display.clear()
    stopVoice()
    publish()
    try {
      if (next) {
        if (verify && next.openRouterKey && next.openRouterKey !== connection?.openRouterKey) {
          const message = await checkScribe(next.openRouterKey)
          if (message) return {field: "openRouterKey" as const, message}
        }
        if (verify) Object.assign(next, await verifyBridge(next))
        await session.secrets.set(SECRET, next)
      } else {
        await session.secrets.delete(SECRET)
      }
      if (!next || next.url !== connection?.url || next.token !== connection?.token) clearTurn()
      connection = next
      if (!micOnly) error = ""
      return null
    } catch (reason) {
      // Even if the device could not save a pause or forget, stop listening.
      if (!next?.enabled && connection) connection.enabled = false
      return {message: errorMessage(reason)}
    } finally {
      saving = false
      startVoice()
      publish()
    }
  }

  session.ui.onOpen(publish)
  session.onVisibilityChange?.(visibility => {
    if (visibility === "foreground" && !session.paused) following?.resume()
  })
  session.onCapabilitiesChange(publish)
  session.ui.handle("read", state)
  session.ui.handle("send", ({text}) => {
    if (!connection || busy() || capturing() || typeof text !== "string" || !text.trim()) return false
    void ask(checkCommand(text, agent()) ? CHECK_REPLIES : text.trim())
    return true
  })
  session.ui.handle("connect", async input => {
    if (busy()) return {message: "Wait for the current request to finish."}
    const next = configure(input, connection, session.wakeWord.isAvailable)
    if ("message" in next) return next
    return save(next, true)
  })
  session.ui.on("listen", async ({enabled}) => {
    if (busy() || capturing() || !connection || typeof enabled !== "boolean") return
    const failure = await save({...connection, enabled}, false)
    if (failure) {
      error = failure.message
      publish()
    }
  })
  session.ui.on("forget", async () => {
    if (busy()) return
    const failure = await save(null, false)
    if (failure) {
      error = failure.message
      publish()
    }
  })
  session.ui.on("check", () => { if (phase === "idle") void ask(CHECK_REPLIES) })
  session.ui.on("cancel", () => voice?.cancel())
  session.ui.on("clear", () => {
    if (phase !== "idle" || saving) return
    clearTurn()
    publish()
  })
  function exchange(requested = id) {
    return requested === id ? {question, messages} : history.find(h => h.id === requested)
  }
  session.ui.on("show", ({id}) => {
    const replay = exchange(id)
    if (phase === "idle" && replay?.messages.length) display.replies(replay)
  })
  session.ui.on("link", ({id, index, part}) => {
    const target = exchange(id)?.messages.find(m => m.index === index)?.runs?.[part]
    if (target?.style === "link" && target.href) session.system.openUrl(target.href)
  })
  session.input.onSemantic("select", () => {
    if (!display.handlesInput()) return
    if (capturing()) voice?.cancel()
    else display.select()
  })
  // Always On can deliver a glasses or phone launch to an existing session
  // without opening a phone page or repeating the ready handshake.
  function activate() {
    if (phase !== "idle") return
    display.dismissPrevious()
    startVoice()
    publish()
  }
  session.onLaunch(activate)
  session.on("ready", async () => {
    try {
      const saved = await session.secrets.get<Connection>(SECRET)
      if (saved) {
        const checked = configure(saved, null, true)
        if ("message" in checked || typeof saved.enabled !== "boolean") {
          error = "The saved bridge settings are invalid. Connect again."
        } else connection = {...checked, detected: agentName(saved.detected), activity: saved.activity === true, enabled: saved.enabled}
      }
    } catch (reason) {
      error = errorMessage(reason)
    }
    phase = "idle"
    activate()
  })
  session.onPause(() => {
    endActivity()
    following?.pause()
    stopVoice()
    publish()
  })
  session.onResume(() => {
    startVoice()
    following?.resume()
    if (unread !== undefined) {
      display.replies({question, messages}, unread)
      unread = undefined
    }
    publish()
  })
  session.permissions.onUpdate(() => {
    if (!session.transcription.hasPermission) {
      if (capturing()) display.clear()
      stopVoice()
    }
    startVoice()
    publish()
  })
  session.onBeforeDisconnect(() => {
    closed = true
    endActivity()
    stopFollowing()
    stopVoice()
  })
}
